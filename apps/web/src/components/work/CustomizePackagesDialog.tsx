import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  PluginError,
  type EnvironmentId,
  type ManagedSkillScope,
  type PluginId,
  type PluginPackageView,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  GitBranchIcon,
  PackageIcon,
  PlugIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { pluginsEnvironment } from "../../state/plugins";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface CustomizeSpaceOption {
  readonly routeProjectKey: string;
  readonly displayName: string;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
}

const isPluginError = Schema.is(PluginError);

export function ImportPluginPackageDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly spaces: ReadonlyArray<CustomizeSpaceOption>;
  readonly onImported?: () => void;
}) {
  const { open, onOpenChange, environmentId, spaces, onImported } = props;
  const gt = useGT();
  const importPackage = useAtomCommand(pluginsEnvironment.importPackage, "import plugin package");

  const [importKind, setImportKind] = useState<"git" | "manifest">("git");
  const [importGitUrl, setImportGitUrl] = useState("");
  const [importGitRef, setImportGitRef] = useState("");
  const [importManifestJson, setImportManifestJson] = useState("");
  const [importScope, setImportScope] = useState<ManagedSkillScope>("personal");
  const [importSpaceKey, setImportSpaceKey] = useState(spaces[0]?.routeProjectKey ?? "");
  const [importEnableConnectors, setImportEnableConnectors] = useState(false);
  const [importingPlugin, setImportingPlugin] = useState(false);

  const selectedSpace = spaces.find((s) => s.routeProjectKey === importSpaceKey) ?? spaces[0];

  const handleImportPlugin = async () => {
    if (!environmentId || importingPlugin) return;
    if (importScope === "space" && !selectedSpace) {
      toastManager.add({ type: "error", title: gt("Select a project for this package") });
      return;
    }
    setImportingPlugin(true);
    const input =
      importKind === "git"
        ? {
            kind: "git" as const,
            url: importGitUrl.trim(),
            ...(importGitRef.trim() ? { ref: importGitRef.trim() } : {}),
            scope: importScope,
            ...(importScope === "space" && selectedSpace
              ? { spaceRoot: selectedSpace.workspaceRoot }
              : {}),
            enableConnectors: importEnableConnectors,
            overwrite: false,
          }
        : {
            kind: "manifest" as const,
            manifestJson: importManifestJson.trim(),
            scope: importScope,
            ...(importScope === "space" && selectedSpace
              ? { spaceRoot: selectedSpace.workspaceRoot }
              : {}),
            enableConnectors: importEnableConnectors,
            overwrite: false,
          };
    let result = await importPackage({ environmentId, input });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      if (isPluginError(failure) && failure.code === "already_exists") {
        const confirmed =
          (await requestConfirmDialog(
            gt("This package is already installed. Reinstall and overwrite its managed files?"),
          )) ??
          window.confirm(
            gt("This package is already installed. Reinstall and overwrite its managed files?"),
          );
        if (confirmed) {
          result = await importPackage({
            environmentId,
            input: { ...input, overwrite: true },
          });
        }
      }
    }
    setImportingPlugin(false);
    if (result._tag === "Success") {
      onOpenChange(false);
      setImportGitUrl("");
      setImportGitRef("");
      setImportManifestJson("");
      onImported?.();
      toastManager.add({
        type: "success",
        title: gt("Imported {name}", { name: result.value.name }),
        description: gt("{skills} skills · {connectors} connectors", {
          skills: result.value.skills.length,
          connectors: result.value.connectorIds.length,
        }),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Import package</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Install bundled SKILL.md workflows and MCP connectors together from a Git repository
              or JSON manifest.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3.5">
            <ToggleGroup
              variant="pill"
              value={[importKind]}
              onValueChange={(next) => {
                const first = next[0];
                if (first === "git" || first === "manifest") setImportKind(first);
              }}
            >
              <Toggle value="git">
                <GitBranchIcon className="size-3.5" aria-hidden />
                <T>Git repository</T>
              </Toggle>
              <Toggle value="manifest">
                <PackageIcon className="size-3.5" aria-hidden />
                <T>JSON bundle</T>
              </Toggle>
            </ToggleGroup>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground">
                  <T>Scope</T>
                </label>
                <Select
                  value={importScope}
                  onValueChange={(value) => {
                    if (value === "personal" || value === "space") setImportScope(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {importScope === "personal"
                        ? gt("Personal (all projects)")
                        : gt("Project only")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="personal">{gt("Personal (all projects)")}</SelectItem>
                    {spaces.length > 0 ? (
                      <SelectItem value="space">{gt("Project only")}</SelectItem>
                    ) : null}
                  </SelectPopup>
                </Select>
              </div>

              {importScope === "space" && spaces.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Project</T>
                  </label>
                  <Select
                    value={selectedSpace?.routeProjectKey ?? ""}
                    onValueChange={(value) => {
                      if (typeof value === "string") setImportSpaceKey(value);
                    }}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue>{selectedSpace?.displayName}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {spaces.map((space) => (
                        <SelectItem key={space.routeProjectKey} value={space.routeProjectKey}>
                          {space.displayName}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>

            {importKind === "git" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <label className="text-xs font-medium text-foreground">
                    <T>Repository URL</T>
                  </label>
                  <Input
                    size="sm"
                    value={importGitUrl}
                    onChange={(event) => setImportGitUrl(event.target.value)}
                    placeholder="https://github.com/org/my-plugin.git"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Branch / tag</T>
                  </label>
                  <Input
                    size="sm"
                    value={importGitRef}
                    onChange={(event) => setImportGitRef(event.target.value)}
                    placeholder="main"
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground">
                  <T>Package manifest JSON</T>
                </label>
                <Textarea
                  rows={6}
                  value={importManifestJson}
                  onChange={(event) => setImportManifestJson(event.target.value)}
                  placeholder={gt("Paste a plugin.json or JSON bundle manifest")}
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  <T>Enable bundled MCP connectors immediately</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Leave off to review bundled servers before starting them.</T>
                </p>
              </div>
              <Switch
                size="sm"
                checked={importEnableConnectors}
                onCheckedChange={setImportEnableConnectors}
              />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={
              importingPlugin ||
              (importKind === "git" ? !importGitUrl.trim() : !importManifestJson.trim())
            }
            onClick={() => void handleImportPlugin()}
          >
            {importingPlugin ? <T>Importing…</T> : <T>Import package</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ManagePluginPackagesDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly packages: ReadonlyArray<PluginPackageView>;
  readonly focusedPackageId?: PluginId | null | undefined;
  readonly canManage: boolean;
  readonly onOpenImport: () => void;
  readonly onSelectSkill: (slug: string) => void;
  readonly onSelectConnector: (connectorId: string) => void;
  readonly onDataChanged?: () => void;
}) {
  const {
    open,
    onOpenChange,
    environmentId,
    packages,
    focusedPackageId,
    canManage,
    onOpenImport,
    onSelectSkill,
    onSelectConnector,
    onDataChanged,
  } = props;
  const gt = useGT();
  const [busyPackageId, setBusyPackageId] = useState<PluginId | null>(null);

  const setPackageEnabled = useAtomCommand(
    pluginsEnvironment.setPackageEnabled,
    "toggle plugin package",
  );
  const deletePackage = useAtomCommand(pluginsEnvironment.deletePackage, "uninstall plugin");
  const refreshPackage = useAtomCommand(pluginsEnvironment.refreshPackage, "refresh plugin");

  const sortedPackages = focusedPackageId
    ? [...packages].sort((left, right) => {
        if (left.id === focusedPackageId) return -1;
        if (right.id === focusedPackageId) return 1;
        return left.name.localeCompare(right.name);
      })
    : packages;

  const handleTogglePackage = async (pkg: PluginPackageView, enabled: boolean) => {
    if (!environmentId || busyPackageId !== null) return;
    setBusyPackageId(pkg.id);
    const result = await setPackageEnabled({
      environmentId,
      input: { id: pkg.id, enabled },
    });
    setBusyPackageId(null);
    if (result._tag === "Success") {
      onDataChanged?.();
    }
  };

  const handleRefreshPackage = async (pkg: PluginPackageView) => {
    if (!environmentId || busyPackageId !== null) return;
    setBusyPackageId(pkg.id);
    const result = await refreshPackage({ environmentId, input: { id: pkg.id } });
    setBusyPackageId(null);
    if (result._tag === "Success") {
      onDataChanged?.();
      toastManager.add({
        type: "success",
        title: gt("Updated {name}", { name: result.value.name }),
      });
    }
  };

  const handleDeletePackage = async (pkg: PluginPackageView) => {
    if (!environmentId || busyPackageId !== null) return;
    const confirmed =
      (await requestConfirmDialog(
        gt("Remove package {name}? Its bundled skills and connectors will be removed.", {
          name: pkg.name,
        }),
      )) ??
      window.confirm(
        gt("Remove package {name}? Its bundled skills and connectors will be removed.", {
          name: pkg.name,
        }),
      );
    if (!confirmed) return;
    setBusyPackageId(pkg.id);
    const result = await deletePackage({ environmentId, input: { id: pkg.id } });
    setBusyPackageId(null);
    if (result._tag === "Success") {
      onDataChanged?.();
      toastManager.add({
        type: "success",
        title: gt("Removed {name}", { name: pkg.name }),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Imported packages</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Manage Git and JSON bundles that supply skills and MCP connectors. Toggle, update, or
              remove a package together.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {sortedPackages.length === 0 ? (
            <Empty size="compact">
              <EmptyHeader className="max-w-md">
                <EmptyMedia variant="icon">
                  <PackageIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No packages imported</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Import a Git repository or JSON bundle to install skills and connectors
                    together.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="flex max-h-96 flex-col gap-2.5 overflow-y-auto pr-1">
              {sortedPackages.map((pkg) => {
                const isFocused = focusedPackageId === pkg.id;
                const isBusy = busyPackageId === pkg.id;
                return (
                  <div
                    key={pkg.id}
                    className={cn(
                      "rounded-2xl border bg-card/55 px-3.5 py-3 transition-colors",
                      isFocused ? "border-primary/60 bg-card" : "border-border/55",
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-card text-foreground/80">
                        <PackageIcon className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {pkg.name}
                          </span>
                          <Badge variant="secondary" size="sm">
                            v{pkg.version}
                          </Badge>
                          <Badge variant="outline" size="sm">
                            {pkg.scope === "personal" ? <T>Personal</T> : <T>Project</T>}
                          </Badge>
                        </div>
                        {pkg.description ? (
                          <p className="text-xs text-muted-foreground">{pkg.description}</p>
                        ) : null}
                        <p className="text-2xs text-muted-foreground">
                          {gt("{skills} skills · {connectors} connectors", {
                            skills: pkg.skills.length,
                            connectors: pkg.connectorIds.length,
                          })}
                        </p>
                      </div>
                      {canManage ? (
                        <div className="flex shrink-0 items-center gap-1">
                          {pkg.source.kind === "git" ? (
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              disabled={isBusy}
                              aria-label={gt("Update package")}
                              onClick={() => void handleRefreshPackage(pkg)}
                            >
                              <RefreshCwIcon
                                className={cn("size-3.5", isBusy && "animate-spin")}
                                aria-hidden
                              />
                            </Button>
                          ) : null}
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={isBusy}
                            aria-label={gt("Remove package")}
                            onClick={() => void handleDeletePackage(pkg)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden />
                          </Button>
                          <Switch
                            size="sm"
                            checked={pkg.enabled}
                            disabled={isBusy}
                            onCheckedChange={(checked) => void handleTogglePackage(pkg, checked)}
                          />
                        </div>
                      ) : null}
                    </div>

                    {pkg.skills.length > 0 || pkg.connectorIds.length > 0 ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-border/45 pt-2.5">
                        {pkg.skills.map((skill) => (
                          <button
                            key={skill.id}
                            type="button"
                            onClick={() => {
                              onOpenChange(false);
                              onSelectSkill(skill.slug);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-background/80 px-2 py-0.5 font-mono text-3xs text-foreground/85 transition-colors hover:border-border hover:bg-accent/55"
                          >
                            <PuzzleIcon className="size-2.5 text-muted-foreground" aria-hidden />/
                            {skill.slug}
                          </button>
                        ))}
                        {pkg.connectorIds.map((connectorId) => (
                          <button
                            key={connectorId}
                            type="button"
                            onClick={() => {
                              onOpenChange(false);
                              onSelectConnector(connectorId);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-background/80 px-2 py-0.5 font-mono text-3xs text-foreground/85 transition-colors hover:border-border hover:bg-accent/55"
                          >
                            <PlugIcon className="size-2.5 text-muted-foreground" aria-hidden />
                            {connectorId}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Close</T>
          </Button>
          {canManage ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onOpenImport();
              }}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              <T>Import package</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
