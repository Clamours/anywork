import { useAtomValue } from "@effect/atom-react";
import type { OfficeRuntimeSandboxBackend } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { officeEnvironment } from "~/state/office";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function formatCommandError(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.trim().length > 0) {
    return cause.message;
  }
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const message = (cause as { readonly message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0) {
      return message;
    }
  }
  return fallback;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sandboxBackendMessage(backend: OfficeRuntimeSandboxBackend) {
  switch (backend) {
    case "seatbelt":
      return msg("Seatbelt");
    case "bubblewrap":
      return msg("Bubblewrap");
    case "srt":
      return msg("Anthropic sandbox-runtime");
    case "codex-windows-sandbox":
      return msg("Codex Windows Sandbox");
    case "codex-cli":
      return msg("Codex CLI Windows Sandbox");
    case "none":
      return msg("None");
  }
}

export function OfficeRuntimeSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const resolve = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const statusQuery = useEnvironmentQuery(
    primaryEnvironmentId
      ? officeEnvironment.runtimeStatus({ environmentId: primaryEnvironmentId, input: {} })
      : null,
    resolve,
  );
  const prepareRuntime = useAtomCommand(officeEnvironment.prepareRuntime, {
    label: "office-runtime-prepare",
  });
  const installSkills = useAtomCommand(officeEnvironment.installSkills, {
    label: "office-runtime-install-skills",
  });
  const removeSkills = useAtomCommand(officeEnvironment.removeSkills, {
    label: "office-runtime-remove-skills",
  });
  const setupSandbox = useAtomCommand(officeEnvironment.setupSandbox, {
    label: "office-runtime-setup-sandbox",
  });

  const canPrepare = useAtomValue(
    officeEnvironment.prepareRuntime.permissionAtom(primaryEnvironmentId ?? null),
  );
  const canInstallSkills = useAtomValue(
    officeEnvironment.installSkills.permissionAtom(primaryEnvironmentId ?? null),
  );
  const canRemoveSkills = useAtomValue(
    officeEnvironment.removeSkills.permissionAtom(primaryEnvironmentId ?? null),
  );
  const canSetupSandbox = useAtomValue(
    officeEnvironment.setupSandbox.permissionAtom(primaryEnvironmentId ?? null),
  );

  const [busyAction, setBusyAction] = useState<
    "prepare" | "installSkills" | "removeSkills" | "setupSandbox" | null
  >(null);

  const status = statusQuery.data;
  const busy = busyAction !== null;

  const handlePrepare = async () => {
    if (!primaryEnvironmentId || busy) return;
    setBusyAction("prepare");
    const result = await prepareRuntime({
      environmentId: primaryEnvironmentId,
      input: { force: status?.python.ready === true, installSkills: true },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      statusQuery.refresh();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt("Office runtime is ready"),
          description: gt(
            "Provisioned the isolated Python environment and bundled Office skills for offline document workflows.",
          ),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not set up Office runtime"),
          description: formatCommandError(
            squashAtomCommandFailure(result),
            resolve(msg("Something went wrong.")),
          ),
        }),
      );
    }
  };

  const handleToggleSkills = async () => {
    if (!primaryEnvironmentId || busy) return;
    const removing = status?.skills.installed === true;
    setBusyAction(removing ? "removeSkills" : "installSkills");
    const result = removing
      ? await removeSkills({ environmentId: primaryEnvironmentId, input: {} })
      : await installSkills({ environmentId: primaryEnvironmentId, input: {} });
    setBusyAction(null);
    if (result._tag === "Success") {
      statusQuery.refresh();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: removing
            ? gt("Removed bundled Office skills")
            : gt("Installed bundled Office skills"),
          description: removing
            ? gt("Removed AnyWork-managed Office skill projections.")
            : gt(
                "Projected office-pptx, office-docx, office-xlsx, and office-pdf skills for local agents.",
              ),
        }),
      );
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: removing
            ? gt("Could not remove Office skills")
            : gt("Could not install Office skills"),
          description: formatCommandError(
            squashAtomCommandFailure(result),
            resolve(msg("Something went wrong.")),
          ),
        }),
      );
    }
  };

  const handleSetupSandbox = async () => {
    if (!primaryEnvironmentId || busy) return;
    setBusyAction("setupSandbox");
    const result = await setupSandbox({
      environmentId: primaryEnvironmentId,
      input: {},
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      statusQuery.refresh();
      const updatedSandbox = result.value.sandbox;
      if (updatedSandbox.enforcing) {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt("Updated OS sandbox configuration"),
            description: gt(
              "Verified OS sandbox availability and read-only access for managed Office runtimes.",
            ),
          }),
        );
      } else {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt("OS sandbox is still inactive"),
            description:
              updatedSandbox.unavailableReason ??
              updatedSandbox.installHint ??
              gt("No supported OS sandbox backend is active on this machine."),
          }),
        );
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not configure OS sandbox"),
          description: formatCommandError(
            squashAtomCommandFailure(result),
            resolve(msg("Something went wrong.")),
          ),
        }),
      );
    }
  };

  const hasBundledRuntime = status?.python.bundledAvailable === true;
  const hasRemoteRuntime = status?.python.remoteAvailable === true;
  const hasPrebuiltRuntime = hasBundledRuntime || hasRemoteRuntime;
  const isServerProvisioning = status?.python.provisioning === true;
  const downloadProgress = status?.python.downloadProgress ?? null;
  const isPreparingRuntime = busyAction === "prepare" || isServerProvisioning;
  const needsUvInstall =
    status != null && !status.python.ready && !hasPrebuiltRuntime && !status.uv.available;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls office runtime status on an interval only while a download/prepare operation is active
  useEffect(() => {
    if (!isPreparingRuntime || !primaryEnvironmentId) return;
    const timer = window.setInterval(() => {
      statusQuery.refresh();
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isPreparingRuntime, primaryEnvironmentId, statusQuery]);

  const provisioningDescription =
    downloadProgress?.stage === "downloading"
      ? downloadProgress.totalBytes != null && downloadProgress.totalBytes > 0
        ? resolve(
            msg("Downloading the Office Python runtime ({downloaded} / {total})...", {
              downloaded: formatMegabytes(downloadProgress.downloadedBytes),
              total: formatMegabytes(downloadProgress.totalBytes),
            }),
          )
        : resolve(
            msg("Downloading the Office Python runtime ({downloaded})...", {
              downloaded: formatMegabytes(downloadProgress.downloadedBytes),
            }),
          )
      : downloadProgress?.stage === "verifying"
        ? resolve(msg("Verifying the downloaded Office Python runtime..."))
        : downloadProgress?.stage === "extracting"
          ? resolve(msg("Extracting the Office Python runtime..."))
          : hasBundledRuntime
            ? resolve(msg("Preparing the built-in Office Python runtime in the background."))
            : resolve(msg("Preparing the Office Python runtime..."));

  const runtimeDescription = statusQuery.error
    ? resolve(msg("Could not check offline Office runtime status."))
    : !status
      ? resolve(
          msg(
            "Manages an isolated uv Python environment (OOXML, openpyxl, pypdfium2) and detects LibreOffice for offline previews and formula checks.",
          ),
        )
      : isPreparingRuntime && !status.python.ready
        ? provisioningDescription
        : status.overallState === "ready"
          ? resolve(
              msg(
                "Ready for offline PowerPoint, Word, Excel, and PDF editing, validation, recalculation, and visual QA.",
              ),
            )
          : status.overallState === "partial"
            ? resolve(
                msg(
                  "Managed Python runtime is ready for OOXML edits and PDF previews. Install LibreOffice to enable Office-to-PNG rendering and Excel formula recalculation.",
                ),
              )
            : hasBundledRuntime
              ? resolve(
                  msg("Built-in Office Python runtime is ready to unpack without installing uv."),
                )
              : hasRemoteRuntime
                ? resolve(
                    msg(
                      "Office Python runtime downloads on demand (~65 MB) on first use without installing uv.",
                    ),
                  )
                : !status.uv.available
                  ? resolve(
                      msg(
                        "Install uv to provision the isolated Office Python runtime without touching system Python.",
                      ),
                    )
                  : resolve(
                      msg(
                        "uv is detected. Set up the isolated Office Python runtime to enable OOXML tools, formula auditing, and visual previews.",
                      ),
                    );

  const missingRuntimeCommand =
    status == null
      ? null
      : needsUvInstall
        ? status.uv.installHint
        : status.overallState === "partial" && !status.libreOffice.available
          ? status.libreOffice.installHint
          : null;

  const skillsInstalled = status?.skills.installed === true;
  const canToggleSkills = skillsInstalled ? canRemoveSkills : canInstallSkills;
  const skippedCustomCount = status?.skills.skippedUserOwned.length ?? 0;

  const skillsDescription = !status
    ? resolve(
        msg(
          "Projects office-pptx, office-docx, office-xlsx, and office-pdf guidance into local agent skill directories without overwriting custom skills.",
        ),
      )
    : skillsInstalled
      ? resolve(
          msg("Installed ({slugs}) for local agents.", {
            slugs: status.skills.slugs.join(", "),
          }),
        )
      : resolve(
          msg(
            "Install bundled playbooks for PowerPoint, Word, Excel, and PDF editing, OOXML checks, and visual QA.",
          ),
        );

  const skillsStatus =
    skippedCustomCount > 0
      ? resolve(
          msg("{count} custom user skill directory was preserved without overwriting.", {
            count: skippedCustomCount,
          }),
        )
      : null;

  const sandboxDescription = resolve(
    msg(
      "Runs offline Office validation, recalculation, and rendering with read-only runtime roots, masked credentials, and offline network rules.",
    ),
  );

  const sandboxStatus =
    status == null
      ? null
      : status.sandbox.enforcing
        ? resolve(
            msg("Active ({backend}).", {
              backend: resolve(sandboxBackendMessage(status.sandbox.backend)),
            }),
          )
        : status.sandbox.policyMode === "off"
          ? (status.sandbox.unavailableReason ??
            resolve(msg("Disabled by environment configuration.")))
          : resolve(
              msg("Inactive: {detail}", {
                detail:
                  status.sandbox.unavailableReason ??
                  status.sandbox.installHint ??
                  resolve(msg("No supported OS sandbox backend detected.")),
              }),
            );

  const showSetupSandbox =
    canSetupSandbox &&
    status != null &&
    status.sandbox.policyMode !== "off" &&
    (status.platform === "win32" || !status.sandbox.enforcing);

  return (
    <>
      <SettingsRow
        {...searchableSetting("office-offline-runtime")}
        description={runtimeDescription}
        status={
          missingRuntimeCommand ? (
            <code className="block break-all rounded-md bg-muted/60 px-2 py-1 font-mono text-2xs text-foreground">
              {missingRuntimeCommand}
            </code>
          ) : null
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || statusQuery.isPending}
              onClick={() => statusQuery.refresh()}
            >
              <T>Refresh</T>
            </Button>
            {canPrepare ? (
              <Button
                size="sm"
                variant={status?.python.ready ? "outline" : "default"}
                disabled={
                  busy ||
                  isServerProvisioning ||
                  !primaryEnvironmentId ||
                  (!hasPrebuiltRuntime && status?.uv.available === false)
                }
                onClick={() => void handlePrepare()}
              >
                {busyAction === "prepare" || isServerProvisioning ? (
                  <T>Setting up...</T>
                ) : status?.python.ready ? (
                  <T>Repair runtime</T>
                ) : (
                  <T>Set up runtime</T>
                )}
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        {...searchableSetting("office-bundled-skills")}
        description={skillsDescription}
        status={skillsStatus}
        control={
          canToggleSkills ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !primaryEnvironmentId}
              onClick={() => void handleToggleSkills()}
            >
              {busyAction === "installSkills" ? (
                <T>Installing skills...</T>
              ) : busyAction === "removeSkills" ? (
                <T>Removing skills...</T>
              ) : skillsInstalled ? (
                <T>Remove skills</T>
              ) : (
                <T>Install skills</T>
              )}
            </Button>
          ) : null
        }
      />
      <SettingsRow
        {...searchableSetting("office-os-sandbox")}
        description={sandboxDescription}
        status={sandboxStatus}
        control={
          showSetupSandbox ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !primaryEnvironmentId}
              onClick={() => void handleSetupSandbox()}
            >
              {busyAction === "setupSandbox" ? (
                <T>Configuring sandbox...</T>
              ) : (
                <T>Set up sandbox</T>
              )}
            </Button>
          ) : null
        }
      />
    </>
  );
}
