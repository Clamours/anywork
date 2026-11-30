import { useAtomValue } from "@effect/atom-react";
import {
  filterCustomizeSkills,
  humanizeSkillDisplayName,
  reconcileCustomizeSkills,
  slugifySkillName,
  type CustomizeTab,
  type ReconciledDiscoveredSkill,
  type ReconciledManagedSkill,
  type SkillScopeFilter,
} from "@t3tools/client-runtime/customize-skills";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  PluginError,
  type EnvironmentId,
  type ManagedSkillDetail,
  type ManagedSkillScope,
  type ManagedSkillSlug,
  type ManagedSkillSummary,
  type PluginId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  MessageSquareIcon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import {
  getSidebarProjectSettingsKey,
  resolvePrimaryProjectGroupMember,
} from "../../sidebarProjectGrouping";
import { useProjects } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { pluginsEnvironment } from "../../state/plugins";
import { useEnvironmentQuery } from "../../state/query";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  CustomizeConnectorsPanel,
  type CustomizeConnectorsPanelHandle,
} from "./CustomizeConnectorsPanel";
import {
  ImportPluginPackageDialog,
  ManagePluginPackagesDialog,
  type CustomizeSpaceOption,
} from "./CustomizePackagesDialog";
import { SkillIcon } from "./SkillIcon";
import {
  WorkBreadcrumbFilter,
  WorkPageIntro,
  WorkPageShell,
  WorkPillSearch,
  WorkSection,
} from "./WorkPageChrome";
import { isScratchSpaceGroup } from "./workOutputModel";

export type { CustomizeTab };

export interface CustomizeRouteSearch {
  readonly tab?: CustomizeTab;
  readonly q?: string;
  readonly env?: EnvironmentId;
  readonly pkg?: PluginId;
}

const ALL_PROVIDERS_VALUE = "__all_providers__";
const isPluginError = Schema.is(PluginError);

const customizeSkillWritePermissionsAtom = environmentAtomList(
  "web-customize-skill-write-permissions",
  (environmentId) => pluginsEnvironment.upsertSkill.permissionAtom(environmentId),
);

export function CustomizePage(props?: {
  readonly search?: CustomizeRouteSearch;
  readonly onSearchChange?: (next: CustomizeRouteSearch) => void;
}) {
  const search = props?.search ?? {};
  const onSearchChange = props?.onSearchChange;
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const groups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const startNewThread = useNewThreadHandler();
  const getManagedSkill = useAtomCommand(pluginsEnvironment.getSkill, "load skill");
  const upsertManagedSkill = useAtomCommand(pluginsEnvironment.upsertSkill, "save skill");
  const deleteManagedSkill = useAtomCommand(pluginsEnvironment.deleteSkill, "delete skill");
  const setManagedSkillEnabled = useAtomCommand(pluginsEnvironment.setSkillEnabled, "toggle skill");
  const copyTimerRef = useRef<number | null>(null);
  const connectorsActionsRef = useRef<CustomizeConnectorsPanelHandle | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the transient copied-state timer on unmount
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  // When controlled by the route, URL search is the single source of truth; uncontrolled mode
  // falls back to local state for standalone component tests.
  const [uncontrolledTab, setUncontrolledTab] = useState<CustomizeTab>(search.tab ?? "connectors");
  const [uncontrolledEnvId, setUncontrolledEnvId] = useState<EnvironmentId | null>(
    search.env ?? null,
  );
  const [query, setQuery] = useState(search.q ?? "");
  const [prevSearchQuery, setPrevSearchQuery] = useState(search.q);
  if (search.q !== prevSearchQuery) {
    setPrevSearchQuery(search.q);
    setQuery(search.q ?? "");
  }

  const tab: CustomizeTab = onSearchChange ? (search.tab ?? "connectors") : uncontrolledTab;

  const updateSearch = (patch: {
    readonly tab?: CustomizeTab;
    readonly q?: string | undefined;
    readonly env?: EnvironmentId | undefined;
    readonly pkg?: PluginId | undefined;
  }) => {
    const nextTab = patch.tab ?? tab;
    const nextQ = "q" in patch ? patch.q : search.q;
    const nextEnv = "env" in patch ? patch.env : search.env;
    const nextPkg = "pkg" in patch ? patch.pkg : search.pkg;
    if (onSearchChange) {
      onSearchChange({
        tab: nextTab,
        ...(nextQ ? { q: nextQ } : {}),
        ...(nextEnv ? { env: nextEnv } : {}),
        ...(nextPkg ? { pkg: nextPkg } : {}),
      });
    } else {
      if (patch.tab !== undefined) setUncontrolledTab(patch.tab);
      if ("env" in patch) setUncontrolledEnvId(patch.env ?? null);
      if ("q" in patch) setQuery(patch.q ?? "");
    }
  };

  const [scopeFilter, setScopeFilter] = useState<SkillScopeFilter>("all");
  const [providerFilter, setProviderFilter] = useState<string>(ALL_PROVIDERS_VALUE);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [selectedManagedEntry, setSelectedManagedEntry] = useState<ReconciledManagedSkill | null>(
    null,
  );
  const [selectedManagedSkillDetail, setSelectedManagedSkillDetail] =
    useState<ManagedSkillDetail | null>(null);
  const managedSkillDetailReqRef = useRef(0);
  const [selectedSpaceKey, setSelectedSpaceKey] = useState<string | null>(null);
  const [copiedSkillId, setCopiedSkillId] = useState<string | null>(null);

  const [importPackageOpen, setImportPackageOpen] = useState(false);
  const [managePackagesOpen, setManagePackagesOpen] = useState(false);
  const [focusedPackageId, setFocusedPackageId] = useState<PluginId | null>(null);

  const [skillDialogOpen, setSkillDialogOpen] = useState(false);
  const [editingManagedSkill, setEditingManagedSkill] = useState<ManagedSkillSummary | null>(null);
  const [createScope, setCreateScope] = useState<ManagedSkillScope>("personal");
  const [createSpaceKey, setCreateSpaceKey] = useState<string>("");
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createInstructions, setCreateInstructions] = useState("");
  const [savingSkill, setSavingSkill] = useState(false);

  const connectedEnvironments = environments.filter((env) => env.serverConfig !== null);
  const requestedEnvId = onSearchChange ? (search.env ?? null) : uncontrolledEnvId;
  const activeEnvironment =
    connectedEnvironments.find((env) => env.environmentId === requestedEnvId) ??
    connectedEnvironments.find((env) => env.environmentId === primaryEnvironmentId) ??
    connectedEnvironments[0] ??
    null;
  const activeEnvId = activeEnvironment?.environmentId ?? null;

  const realSpaces = groups
    .filter(
      (group) => !group.archived && !isScratchSpaceGroup(group) && group.memberProjects.length > 0,
    )
    .map((group) => ({
      group,
      routeProjectKey: getSidebarProjectSettingsKey(group, groupingSettings, projects),
    }));

  const connectorSpaceOptions: Array<CustomizeSpaceOption> = realSpaces.flatMap((space) => {
    const primary = resolvePrimaryProjectGroupMember(space.group);
    if (!primary) return [];
    return [
      {
        routeProjectKey: space.routeProjectKey,
        displayName: space.group.displayName,
        environmentId: primary.environmentId,
        workspaceRoot: primary.workspaceRoot,
      },
    ];
  });

  const activeEnvSpaceOptions = connectorSpaceOptions.filter(
    (space) => space.environmentId === activeEnvId,
  );
  const activeEnvSpaceRoots = activeEnvSpaceOptions.map((space) => space.workspaceRoot);

  const managedSkillsQuery = useEnvironmentQuery(
    activeEnvId
      ? pluginsEnvironment.listSkills({
          environmentId: activeEnvId,
          input: { spaceRoots: activeEnvSpaceRoots },
        })
      : null,
  );
  const packagesQuery = useEnvironmentQuery(
    activeEnvId
      ? pluginsEnvironment.listPackages({
          environmentId: activeEnvId,
          input: { spaceRoots: activeEnvSpaceRoots },
        })
      : null,
  );

  const canManagePackages =
    useAtomValue(pluginsEnvironment.upsertConnector.permissionAtom(activeEnvId)) === true &&
    activeEnvId !== null;

  const allEnvIds = [
    ...new Set([
      ...(activeEnvId ? [activeEnvId] : []),
      ...realSpaces.flatMap((space) =>
        space.group.memberProjects.map((member) => member.environmentId),
      ),
    ]),
  ];
  const writePermissions = useAtomValue(
    customizeSkillWritePermissionsAtom(environmentIdsKey(allEnvIds)),
  );
  const canWriteEnvMap = new Map<EnvironmentId, boolean>(
    allEnvIds.map((envId, index) => [envId, writePermissions[index] === true]),
  );
  const writableSpaces = realSpaces.filter((space) => {
    const primary = resolvePrimaryProjectGroupMember(space.group);
    return primary !== null && canWriteEnvMap.get(primary.environmentId) === true;
  });
  const canWritePersonalSkills = activeEnvId !== null && canWriteEnvMap.get(activeEnvId) === true;
  const canCreateAnySkill = canWritePersonalSkills || writableSpaces.length > 0;

  const defaultSpace = realSpaces.find((space) => space.group.pinned) ?? realSpaces[0] ?? null;
  const activeSpaceForSkill =
    realSpaces.find((space) => space.routeProjectKey === selectedSpaceKey) ?? defaultSpace;

  const packages = packagesQuery.data?.packages ?? [];
  const managedSkills = managedSkillsQuery.data?.skills ?? [];

  const reconciledSkills = reconcileCustomizeSkills({
    managedSkills,
    managedEnvironmentId: activeEnvId,
    environments: activeEnvironment
      ? [
          {
            environmentId: activeEnvironment.environmentId,
            environmentLabel: activeEnvironment.label,
            providers: providersByEnvironment.get(activeEnvironment.environmentId) ?? [],
          },
        ]
      : [],
    resolveProviderDisplayName: resolveProviderInstanceDisplayName,
  });

  const skillProviderNames = reconciledSkills.providerDisplayNames;
  const effectiveProviderFilter =
    providerFilter !== ALL_PROVIDERS_VALUE && skillProviderNames.includes(providerFilter)
      ? providerFilter
      : null;

  const filteredSkills = filterCustomizeSkills(reconciledSkills, {
    scope: scopeFilter,
    providerDisplayName: effectiveProviderFilter,
    query,
  });

  const activeDiscoveredSkill: ReconciledDiscoveredSkill | null =
    selectedSkillId !== null
      ? (reconciledSkills.discovered.find((entry) => entry.id === selectedSkillId) ?? null)
      : null;

  const isPackageDialogOpen = managePackagesOpen || search.pkg !== undefined;
  const effectiveFocusedPackageId = focusedPackageId ?? search.pkg ?? null;

  const openPackageManager = (packageId?: PluginId | null) => {
    setFocusedPackageId(packageId ?? null);
    setManagePackagesOpen(true);
  };

  const handlePackagesDialogOpenChange = (open: boolean) => {
    setManagePackagesOpen(open);
    if (!open) {
      setFocusedPackageId(null);
      if (search.pkg !== undefined) {
        updateSearch({ pkg: undefined });
      }
    }
  };

  const refreshAllPluginData = () => {
    managedSkillsQuery.refresh();
    packagesQuery.refresh();
  };

  const sourceLabels = {
    app: gt("Built-in"),
    repo: gt("Project"),
    project: gt("Project"),
    personal: gt("Personal"),
    system: gt("Built-in"),
    other: gt("Custom"),
  } as const;

  const scopeOptions = (
    [
      { value: "all", label: gt("All"), count: reconciledSkills.scopeCounts.all },
      { value: "space", label: gt("Project"), count: reconciledSkills.scopeCounts.space },
      { value: "personal", label: gt("Personal"), count: reconciledSkills.scopeCounts.personal },
      { value: "builtin", label: gt("Built-in"), count: reconciledSkills.scopeCounts.builtin },
    ] as const
  ).filter((option) => option.value === "all" || option.count > 0);

  const skillTemplates = [
    {
      id: "brief",
      label: gt("Executive brief"),
      name: gt("Executive Brief"),
      description: gt("Summarize documents into a concise conclusion-first briefing."),
      instructions: gt(
        "1. Lead with a 3-bullet executive summary.\n2. Highlight key metrics, decisions needed, and open risks.\n3. Keep tone crisp, objective, and ready to share with leadership.",
      ),
    },
    {
      id: "review",
      label: gt("Doc review"),
      name: gt("Document Review"),
      description: gt("Audit clarity, consistency, and missing evidence in a draft."),
      instructions: gt(
        "1. Check all numbers, dates, and assumptions for internal consistency.\n2. Flag unclear sections and propose tighter rewrites.\n3. End with a prioritized checklist of edits.",
      ),
    },
    {
      id: "meeting",
      label: gt("Meeting notes"),
      name: gt("Meeting Notes"),
      description: gt("Turn raw notes into decisions, owners, and dated action items."),
      instructions: gt(
        "1. Extract Decisions, Open Questions, and Action Items.\n2. Format Action Items as a table with Owner, Deliverable, and Due Date.\n3. Preserve concrete details without filler.",
      ),
    },
  ] as const;

  const handleUseSkillSlugInChat = (skillSlug: string, spaceOverrideKey?: string | null) => {
    const targetSpace =
      realSpaces.find((space) => space.routeProjectKey === spaceOverrideKey) ?? activeSpaceForSkill;
    const targetMember =
      (targetSpace ? resolvePrimaryProjectGroupMember(targetSpace.group) : null) ??
      projects.find((project) => project.archivedAt == null) ??
      null;
    if (!targetMember) {
      void navigate({ to: "/spaces" });
      return;
    }
    void startNewThread(scopeProjectRef(targetMember.environmentId, targetMember.id), {
      prompt: `/${skillSlug} `,
    });
  };

  const copySkillTrigger = async (skillId: string, skillName: string) => {
    const trigger = `/${skillName}`;
    try {
      await navigator.clipboard.writeText(trigger);
      setCopiedSkillId(skillId);
      toastManager.add({
        type: "success",
        title: gt("Copied {trigger}", { trigger }),
        description: gt("Paste it in any chat composer to run this skill."),
      });
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedSkillId((current) => (current === skillId ? null : current));
      }, 2000);
    } catch {
      toastManager.add({
        type: "error",
        title: gt("Could not copy skill command"),
      });
    }
  };

  const openCreateSkillDialog = () => {
    const preferredWritable =
      writableSpaces.find((space) => space.group.pinned) ?? writableSpaces[0] ?? defaultSpace;
    setEditingManagedSkill(null);
    setCreateScope(canWritePersonalSkills ? "personal" : "space");
    setCreateSpaceKey(preferredWritable?.routeProjectKey ?? "");
    setCreateName("");
    setCreateDescription("");
    setCreateInstructions("");
    setSkillDialogOpen(true);
  };

  const openManagedSkillDetail = async (entry: ReconciledManagedSkill) => {
    const skill = entry.skill;
    setSelectedManagedEntry(entry);
    setSelectedManagedSkillDetail(null);
    if (!activeEnvId) return;
    const reqId = ++managedSkillDetailReqRef.current;
    const result = await getManagedSkill({
      environmentId: activeEnvId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
        ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
      },
    });
    if (reqId === managedSkillDetailReqRef.current && result._tag === "Success") {
      setSelectedManagedSkillDetail(result.value);
    }
  };

  const openEditManagedSkillDialog = async (skill: ManagedSkillSummary) => {
    if (!activeEnvId || skill.pluginId) return;
    const result = await getManagedSkill({
      environmentId: activeEnvId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
      },
    });
    if (result._tag !== "Success") return;
    const detail = result.value;
    setEditingManagedSkill(skill);
    setCreateScope(detail.scope);
    const matchingSpace = connectorSpaceOptions.find(
      (option) => option.workspaceRoot === detail.spaceRoot,
    );
    setCreateSpaceKey(matchingSpace?.routeProjectKey ?? "");
    setCreateName(detail.displayName);
    setCreateDescription(detail.description);
    setCreateInstructions(detail.instructions);
    managedSkillDetailReqRef.current += 1;
    setSelectedManagedEntry(null);
    setSelectedManagedSkillDetail(null);
    setSkillDialogOpen(true);
  };

  const createSlug = (
    editingManagedSkill ? editingManagedSkill.slug : slugifySkillName(createName)
  ) as ManagedSkillSlug;
  const createTargetSpace =
    writableSpaces.find((space) => space.routeProjectKey === createSpaceKey) ??
    writableSpaces[0] ??
    null;
  const createTargetMember = createTargetSpace
    ? resolvePrimaryProjectGroupMember(createTargetSpace.group)
    : null;
  const targetEnvId =
    createScope === "space" ? (createTargetMember?.environmentId ?? null) : activeEnvId;
  const canWriteCreateTarget =
    targetEnvId !== null &&
    canWriteEnvMap.get(targetEnvId) === true &&
    (createScope === "personal" || createTargetMember !== null);

  const handleSaveSkill = async () => {
    if (savingSkill || !targetEnvId || !canWriteCreateTarget) return;
    if (!createSlug) {
      toastManager.add({
        type: "error",
        title: gt("Enter a skill name with letters or numbers"),
      });
      return;
    }

    const baseInput = {
      scope: createScope,
      slug: createSlug,
      displayName: createName.trim() || createSlug,
      description: createDescription.trim(),
      instructions:
        createInstructions.trim() || gt("Describe how the assistant should execute this workflow."),
      ...(createScope === "space" && createTargetMember
        ? { spaceRoot: createTargetMember.workspaceRoot }
        : {}),
      enabled: editingManagedSkill ? editingManagedSkill.enabled : true,
      overwrite: editingManagedSkill !== null,
    };

    setSavingSkill(true);
    let result = await upsertManagedSkill({
      environmentId: targetEnvId,
      input: baseInput,
    });
    if (result._tag === "Failure" && editingManagedSkill === null) {
      const failure = squashAtomCommandFailure(result);
      if (isPluginError(failure) && failure.code === "already_exists") {
        const confirmed =
          (await requestConfirmDialog(
            gt("Overwrite existing skill /{slug}?", { slug: createSlug }),
          )) ?? window.confirm(gt("Overwrite existing skill /{slug}?", { slug: createSlug }));
        if (confirmed) {
          result = await upsertManagedSkill({
            environmentId: targetEnvId,
            input: { ...baseInput, overwrite: true },
          });
        }
      }
    }
    setSavingSkill(false);
    if (result._tag === "Success") {
      setSkillDialogOpen(false);
      managedSkillsQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt("Saved skill /{slug}", { slug: result.value.slug }),
        description:
          result.value.projectedPaths.length > 0
            ? gt("Synced across assistants automatically.")
            : gt("Stored at {path}.", { path: result.value.filePath }),
      });
    }
  };

  const handleToggleManagedSkill = async (skill: ManagedSkillSummary, enabled: boolean) => {
    if (!activeEnvId) return;
    const result = await setManagedSkillEnabled({
      environmentId: activeEnvId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
        ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
        enabled,
      },
    });
    if (result._tag === "Success") {
      managedSkillsQuery.refresh();
    }
  };

  const handleDeleteManagedSkill = async (skill: ManagedSkillSummary) => {
    if (!activeEnvId || skill.pluginId) return;
    const confirmed =
      (await requestConfirmDialog(
        gt("Delete skill /{slug}? Its cross-provider synced copies will also be removed.", {
          slug: skill.slug,
        }),
      )) ??
      window.confirm(
        gt("Delete skill /{slug}? Its cross-provider synced copies will also be removed.", {
          slug: skill.slug,
        }),
      );
    if (!confirmed) return;
    const result = await deleteManagedSkill({
      environmentId: activeEnvId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
      },
    });
    if (result._tag === "Success") {
      if (selectedManagedEntry?.skill.id === skill.id) {
        managedSkillDetailReqRef.current += 1;
        setSelectedManagedEntry(null);
        setSelectedManagedSkillDetail(null);
      }
      managedSkillsQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt("Deleted skill /{slug}", { slug: skill.slug }),
      });
    }
  };

  const selectedManagedSkill = selectedManagedEntry?.skill ?? null;

  return (
    <WorkPageShell
      label={gt("Customize")}
      width="wide"
      extra={
        <>
          <ImportPluginPackageDialog
            open={importPackageOpen}
            onOpenChange={setImportPackageOpen}
            environmentId={activeEnvId}
            spaces={activeEnvSpaceOptions}
            onImported={refreshAllPluginData}
          />

          <ManagePluginPackagesDialog
            open={isPackageDialogOpen}
            onOpenChange={handlePackagesDialogOpenChange}
            environmentId={activeEnvId}
            packages={packages}
            focusedPackageId={effectiveFocusedPackageId}
            canManage={canManagePackages}
            onOpenImport={() => setImportPackageOpen(true)}
            onSelectSkill={(slug) => {
              setQuery(slug);
              updateSearch({ tab: "skills", q: slug, pkg: undefined });
            }}
            onSelectConnector={(connectorId) => {
              setQuery(connectorId);
              updateSearch({ tab: "connectors", q: connectorId, pkg: undefined });
            }}
            onDataChanged={refreshAllPluginData}
          />

          <Dialog open={skillDialogOpen} onOpenChange={setSkillDialogOpen}>
            <DialogPopup className="max-w-lg">
              <DialogHeader>
                <DialogTitle>
                  {editingManagedSkill ? <T>Edit skill</T> : <T>Create skill</T>}
                </DialogTitle>
                <DialogDescription>
                  <T>
                    Saves a reusable SKILL.md workflow and automatically syncs it across Claude,
                    Codex, and other connected assistants.
                  </T>
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-3.5">
                  {!editingManagedSkill ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-2xs text-muted-foreground">
                        <T>Starter templates:</T>
                      </span>
                      {skillTemplates.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            setCreateName(tpl.name);
                            setCreateDescription(tpl.description);
                            setCreateInstructions(tpl.instructions);
                          }}
                          className="cursor-pointer rounded-full border border-border/65 bg-background/80 px-2.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {!editingManagedSkill ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-medium text-foreground">
                          <T>Scope</T>
                        </label>
                        <Select
                          value={createScope}
                          onValueChange={(value) => {
                            if (value === "personal" || value === "space") setCreateScope(value);
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue>
                              {createScope === "personal"
                                ? gt("Personal (all projects)")
                                : gt("Project only")}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {canWritePersonalSkills ? (
                              <SelectItem value="personal">
                                {gt("Personal (all projects)")}
                              </SelectItem>
                            ) : null}
                            {writableSpaces.length > 0 ? (
                              <SelectItem value="space">{gt("Project only")}</SelectItem>
                            ) : null}
                          </SelectPopup>
                        </Select>
                      </div>

                      {createScope === "space" && writableSpaces.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <label className="text-xs font-medium text-foreground">
                            <T>Project</T>
                          </label>
                          <Select
                            value={createTargetSpace?.routeProjectKey ?? ""}
                            onValueChange={(value) => {
                              if (typeof value === "string") setCreateSpaceKey(value);
                            }}
                          >
                            <SelectTrigger size="sm">
                              <SelectValue>
                                {createTargetSpace?.group.displayName ?? gt("Choose a project")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {writableSpaces.map((space) => (
                                <SelectItem
                                  key={space.routeProjectKey}
                                  value={space.routeProjectKey}
                                >
                                  {space.group.displayName}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Skill name</T>
                    </label>
                    <Input
                      size="sm"
                      value={createName}
                      onChange={(event) => setCreateName(event.target.value)}
                      placeholder={gt("e.g. Weekly Status Update")}
                    />
                    {createSlug ? (
                      <p className="font-mono text-3xs text-muted-foreground">
                        {createScope === "space"
                          ? `/${createSlug} · .agents/skills/${createSlug}/SKILL.md + .claude/skills`
                          : `/${createSlug} · Personal global skill (synced across assistants)`}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Description</T>
                    </label>
                    <Input
                      size="sm"
                      value={createDescription}
                      onChange={(event) => setCreateDescription(event.target.value)}
                      placeholder={gt("When should assistants use this skill?")}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Instructions</T>
                    </label>
                    <Textarea
                      rows={5}
                      value={createInstructions}
                      onChange={(event) => setCreateInstructions(event.target.value)}
                      placeholder={gt(
                        "Step-by-step instructions, formatting rules, and quality checks…",
                      )}
                    />
                  </div>
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSkillDialogOpen(false)}>
                  <T>Cancel</T>
                </Button>
                <Button
                  disabled={savingSkill || !createSlug || !canWriteCreateTarget}
                  onClick={() => void handleSaveSkill()}
                >
                  {savingSkill ? (
                    <T>Saving…</T>
                  ) : editingManagedSkill ? (
                    <T>Save changes</T>
                  ) : (
                    <T>Create skill</T>
                  )}
                </Button>
              </DialogFooter>
            </DialogPopup>
          </Dialog>

          <Dialog
            open={selectedManagedSkill !== null}
            onOpenChange={(open) => {
              if (!open) {
                managedSkillDetailReqRef.current += 1;
                setSelectedManagedEntry(null);
                setSelectedManagedSkillDetail(null);
              }
            }}
          >
            <DialogPopup className="max-w-lg">
              {selectedManagedSkill && selectedManagedEntry ? (
                <>
                  <DialogHeader>
                    <div className="flex items-center gap-3">
                      <SkillIcon
                        skill={{
                          name: selectedManagedSkill.slug,
                          displayName: selectedManagedSkill.displayName,
                          description: selectedManagedSkill.description,
                          path: selectedManagedSkill.filePath,
                          icon: selectedManagedSkill.icon,
                          brandColor: selectedManagedSkill.brandColor,
                          iconPath: selectedManagedSkill.iconPath,
                          iconUrl: selectedManagedSkill.iconUrl,
                        }}
                        environmentId={activeEnvId}
                        size="md"
                      />
                      <div className="min-w-0">
                        <DialogTitle>
                          <span className="block truncate">{selectedManagedSkill.displayName}</span>
                        </DialogTitle>
                        <DialogDescription>
                          {selectedManagedSkill.pluginId
                            ? gt("Imported from package {name}", {
                                name: selectedManagedSkill.pluginId,
                              })
                            : selectedManagedSkill.scope === "personal"
                              ? gt("Personal skill · synced across assistants")
                              : gt("Project skill · synced across assistants")}
                        </DialogDescription>
                      </div>
                    </div>
                  </DialogHeader>
                  <DialogPanel>
                    <div className="flex flex-col gap-4">
                      {selectedManagedSkill.description ? (
                        <p className="text-sm leading-relaxed text-foreground/90">
                          {selectedManagedSkill.description}
                        </p>
                      ) : null}
                      {selectedManagedSkill.pluginId ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            {gt("Imported from package {name}", {
                              name: selectedManagedSkill.pluginId,
                            })}
                          </span>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              const pkgId = selectedManagedSkill.pluginId;
                              setSelectedManagedEntry(null);
                              setSelectedManagedSkillDetail(null);
                              if (pkgId) openPackageManager(pkgId);
                            }}
                          >
                            <PackageIcon className="size-3.5" aria-hidden />
                            <T>Manage package</T>
                          </Button>
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3.5 py-2.5">
                        <code className="truncate font-mono text-xs text-foreground">
                          /{selectedManagedSkill.slug}
                        </code>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void copySkillTrigger(
                              selectedManagedSkill.id,
                              selectedManagedSkill.slug,
                            )
                          }
                        >
                          {copiedSkillId === selectedManagedSkill.id ? (
                            <CheckIcon className="size-3.5 text-success" aria-hidden />
                          ) : (
                            <CopyIcon className="size-3.5" aria-hidden />
                          )}
                          {copiedSkillId === selectedManagedSkill.id ? <T>Copied</T> : <T>Copy</T>}
                        </Button>
                      </div>
                      {selectedManagedEntry.syncedProviders.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Active in assistants</T>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {selectedManagedEntry.syncedProviders.map((provider) => (
                              <Badge
                                key={provider.providerInstanceId}
                                variant="secondary"
                                size="sm"
                              >
                                {provider.providerDisplayName}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {(selectedManagedSkillDetail?.assetPaths?.length ??
                        selectedManagedSkill.assetCount ??
                        0) > 0 ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <span className="text-2xs font-medium text-muted-foreground">
                              <T>Bundled files</T>
                            </span>
                            <Badge variant="outline" size="sm">
                              {gt("{count, plural, one {{count} file} other {{count} files}}", {
                                count:
                                  selectedManagedSkillDetail?.assetPaths?.length ??
                                  selectedManagedSkill.assetCount ??
                                  0,
                              })}
                            </Badge>
                            {selectedManagedSkillDetail?.hasScripts ||
                            selectedManagedSkill.hasScripts ? (
                              <Badge variant="secondary" size="sm">
                                <T>Scripts</T>
                              </Badge>
                            ) : null}
                          </div>
                          {selectedManagedSkillDetail?.assetPaths &&
                          selectedManagedSkillDetail.assetPaths.length > 0 ? (
                            <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                              {selectedManagedSkillDetail.assetPaths.map((assetPath) => (
                                <p
                                  key={assetPath}
                                  className="break-all font-mono text-3xs text-muted-foreground"
                                >
                                  {assetPath}
                                </p>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {selectedManagedSkill.projectedPaths.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Synced locations</T>
                          </div>
                          <div className="space-y-0.5">
                            {selectedManagedSkill.projectedPaths.map((projectedPath) => (
                              <p
                                key={projectedPath}
                                className="break-all font-mono text-3xs text-muted-foreground"
                              >
                                {projectedPath}
                              </p>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="space-y-1">
                        <div className="text-2xs font-medium text-muted-foreground">
                          <T>Source file</T>
                        </div>
                        <p className="break-all font-mono text-3xs text-muted-foreground">
                          {selectedManagedSkill.filePath}
                        </p>
                      </div>
                    </div>
                  </DialogPanel>
                  <DialogFooter>
                    {!selectedManagedSkill.pluginId && canCreateAnySkill ? (
                      <>
                        <Button
                          variant="outline"
                          onClick={() => void openEditManagedSkillDialog(selectedManagedSkill)}
                        >
                          <PencilIcon className="size-3.5" aria-hidden />
                          <T>Edit</T>
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => void handleDeleteManagedSkill(selectedManagedSkill)}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                          <T>Delete</T>
                        </Button>
                      </>
                    ) : null}
                    <Button
                      onClick={() => {
                        const chosen = selectedManagedSkill;
                        setSelectedManagedEntry(null);
                        setSelectedManagedSkillDetail(null);
                        handleUseSkillSlugInChat(chosen.slug);
                      }}
                    >
                      <MessageSquareIcon className="size-3.5" aria-hidden />
                      <T>Use in chat</T>
                    </Button>
                  </DialogFooter>
                </>
              ) : null}
            </DialogPopup>
          </Dialog>

          <Dialog
            open={activeDiscoveredSkill !== null}
            onOpenChange={(open) => {
              if (!open) setSelectedSkillId(null);
            }}
          >
            <DialogPopup className="max-w-lg">
              {activeDiscoveredSkill ? (
                <>
                  <DialogHeader>
                    <div className="flex items-center gap-3">
                      <SkillIcon
                        skill={activeDiscoveredSkill.skill}
                        environmentId={activeDiscoveredSkill.environmentId}
                        size="md"
                      />
                      <div className="min-w-0">
                        <DialogTitle>
                          <span className="block truncate">
                            {humanizeSkillDisplayName(activeDiscoveredSkill.skill)}
                          </span>
                        </DialogTitle>
                        <DialogDescription>
                          {`${activeDiscoveredSkill.providers.map((p) => p.providerDisplayName).join(" · ")} · ${sourceLabels[activeDiscoveredSkill.sourceKind]}`}
                        </DialogDescription>
                      </div>
                    </div>
                  </DialogHeader>
                  <DialogPanel>
                    <div className="flex flex-col gap-4">
                      {activeDiscoveredSkill.skill.description ||
                      activeDiscoveredSkill.skill.shortDescription ? (
                        <div className="space-y-1">
                          <div className="text-xs font-medium text-muted-foreground">
                            <T>What it does</T>
                          </div>
                          <p className="text-sm leading-relaxed text-foreground/90">
                            {activeDiscoveredSkill.skill.description ??
                              activeDiscoveredSkill.skill.shortDescription}
                          </p>
                        </div>
                      ) : null}

                      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Slash command</T>
                          </div>
                          <code className="block truncate font-mono text-xs text-foreground">
                            /{activeDiscoveredSkill.skill.name}
                          </code>
                        </div>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void copySkillTrigger(
                              activeDiscoveredSkill.id,
                              activeDiscoveredSkill.skill.name,
                            )
                          }
                        >
                          {copiedSkillId === activeDiscoveredSkill.id ? (
                            <CheckIcon className="size-3.5 text-success" aria-hidden />
                          ) : (
                            <CopyIcon className="size-3.5" aria-hidden />
                          )}
                          {copiedSkillId === activeDiscoveredSkill.id ? <T>Copied</T> : <T>Copy</T>}
                        </Button>
                      </div>

                      {realSpaces.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="text-xs font-medium text-foreground">
                            <T>Run in project</T>
                          </div>
                          <Select
                            value={activeSpaceForSkill?.routeProjectKey ?? ""}
                            onValueChange={(value) => {
                              if (typeof value === "string") setSelectedSpaceKey(value);
                            }}
                          >
                            <SelectTrigger size="sm">
                              <SelectValue>
                                {activeSpaceForSkill?.group.displayName ?? gt("Choose a project")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="end" alignItemWithTrigger={false}>
                              {realSpaces.map((space) => (
                                <SelectItem
                                  key={space.routeProjectKey}
                                  value={space.routeProjectKey}
                                >
                                  {space.group.displayName}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}

                      <div className="space-y-1">
                        <div className="text-2xs font-medium text-muted-foreground">
                          <T>Location</T>
                        </div>
                        <p className="break-all font-mono text-3xs text-muted-foreground">
                          {activeDiscoveredSkill.skill.path}
                        </p>
                      </div>
                    </div>
                  </DialogPanel>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setSelectedSkillId(null)}>
                      <T>Close</T>
                    </Button>
                    <Button
                      onClick={() => {
                        const chosen = activeDiscoveredSkill;
                        setSelectedSkillId(null);
                        handleUseSkillSlugInChat(
                          chosen.skill.name,
                          activeSpaceForSkill?.routeProjectKey ?? null,
                        );
                      }}
                    >
                      <MessageSquareIcon className="size-3.5" aria-hidden />
                      <T>Use in chat</T>
                    </Button>
                  </DialogFooter>
                </>
              ) : null}
            </DialogPopup>
          </Dialog>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <WorkPageIntro
          title={tab === "connectors" ? <T>Connectors</T> : <T>Skills</T>}
          description={
            tab === "connectors" ? (
              <T>Connect external MCP servers once and share their tools across every assistant.</T>
            ) : (
              <T>Create, edit, and sync reusable SKILL.md workflows across all assistants.</T>
            )
          }
          actions={
            tab === "connectors" ? (
              <>
                <WorkPillSearch
                  value={query}
                  onChange={setQuery}
                  placeholder={gt("Search connectors…")}
                  ariaLabel={gt("Search connectors")}
                  clearLabel={gt("Clear search")}
                />
                {canManagePackages ? (
                  <>
                    <Menu>
                      <MenuTrigger render={<Button size="pill" variant="secondary" />}>
                        <DownloadIcon className="size-3.5" aria-hidden />
                        <T>Import</T>
                        <ChevronDownIcon className="size-3.5 opacity-70" aria-hidden />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => connectorsActionsRef.current?.openLocalImport()}>
                          <TerminalIcon className="size-3.5" aria-hidden />
                          <T>From local CLIs</T>
                        </MenuItem>
                        <MenuItem onClick={() => setImportPackageOpen(true)}>
                          <PackageIcon className="size-3.5" aria-hidden />
                          <T>From Git or JSON package</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <Button
                      size="pill"
                      onClick={() => connectorsActionsRef.current?.openAddCustom()}
                    >
                      <T>Add custom</T>
                    </Button>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <WorkPillSearch
                  value={query}
                  onChange={setQuery}
                  placeholder={gt("Search skills…")}
                  ariaLabel={gt("Search skills")}
                  clearLabel={gt("Clear search")}
                />
                {canManagePackages ? (
                  <Button
                    size="pill"
                    variant="secondary"
                    onClick={() => setImportPackageOpen(true)}
                  >
                    <PackageIcon className="size-3.5" aria-hidden />
                    <T>Import package</T>
                  </Button>
                ) : null}
                {canCreateAnySkill ? (
                  <Button size="pill" onClick={openCreateSkillDialog}>
                    <T>New skill</T>
                  </Button>
                ) : null}
              </>
            )
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              variant="pill"
              aria-label={gt("Customize sections")}
              value={[tab]}
              onValueChange={(next) => {
                const first = next[0];
                if (first === "connectors" || first === "skills") {
                  setQuery("");
                  updateSearch({ tab: first, q: undefined, pkg: undefined });
                }
              }}
            >
              <Toggle value="connectors">
                <T>Connectors</T>
              </Toggle>
              <Toggle value="skills">
                <T>Skills</T>
              </Toggle>
            </ToggleGroup>

            {packages.length > 0 ? (
              <Button size="sm-pill" variant="secondary" onClick={() => openPackageManager(null)}>
                <PackageIcon className="size-3.5" aria-hidden />
                {gt("Imported packages ({count})", { count: packages.length })}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {connectedEnvironments.length > 1 && activeEnvironment ? (
              <WorkBreadcrumbFilter
                value={activeEnvironment.environmentId}
                label={activeEnvironment.label}
                ariaLabel={gt("Environment")}
                options={connectedEnvironments.map((env) => ({
                  value: env.environmentId,
                  label: env.label,
                }))}
                onValueChange={(nextEnv) => {
                  updateSearch({ env: nextEnv as EnvironmentId });
                }}
              />
            ) : null}

            {tab === "skills" ? (
              <>
                {scopeOptions.length > 1 ? (
                  <ToggleGroup
                    variant="pill"
                    aria-label={gt("Skill scope")}
                    value={[scopeFilter]}
                    onValueChange={(next) => {
                      const first = next[0];
                      if (
                        first === "all" ||
                        first === "space" ||
                        first === "personal" ||
                        first === "builtin"
                      ) {
                        setScopeFilter(first);
                      }
                    }}
                  >
                    {scopeOptions.map((option) => (
                      <Toggle key={option.value} value={option.value}>
                        {option.label}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                ) : null}
                {skillProviderNames.length > 1 ? (
                  <WorkBreadcrumbFilter
                    value={effectiveProviderFilter ?? ALL_PROVIDERS_VALUE}
                    label={effectiveProviderFilter ?? gt("All assistants")}
                    ariaLabel={gt("Filter by assistant")}
                    separateFirst
                    options={[
                      { value: ALL_PROVIDERS_VALUE, label: gt("All assistants") },
                      ...skillProviderNames.map((name) => ({ value: name, label: name })),
                    ]}
                    onValueChange={setProviderFilter}
                  />
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>

      {tab === "connectors" ? (
        <CustomizeConnectorsPanel
          environmentId={activeEnvId}
          spaces={activeEnvSpaceOptions}
          query={query}
          actionsRef={connectorsActionsRef}
          onOpenPackage={(packageId) => openPackageManager(packageId)}
          onDataChanged={refreshAllPluginData}
        />
      ) : (
        <div className="flex flex-col gap-8">
          {filteredSkills.managed.length > 0 ? (
            <WorkSection title={<T>Managed by AnyWork</T>} surface="plain">
              <div className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border/50 pt-3 md:grid-cols-2">
                {filteredSkills.managed.map((entry) => {
                  const skill = entry.skill;
                  return (
                    <div
                      key={skill.id}
                      className="flex min-w-0 items-center gap-3 rounded-2xl border border-border/45 bg-card/45 px-3.5 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => void openManagedSkillDetail(entry)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none"
                      >
                        <SkillIcon
                          skill={{
                            name: skill.slug,
                            displayName: skill.displayName,
                            description: skill.description,
                            path: skill.filePath,
                            icon: skill.icon,
                            brandColor: skill.brandColor,
                            iconPath: skill.iconPath,
                            iconUrl: skill.iconUrl,
                          }}
                          environmentId={activeEnvId}
                          size="md"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {skill.displayName}
                            </span>
                            <Badge variant="outline" size="sm">
                              {skill.scope === "personal" ? <T>Personal</T> : <T>Project</T>}
                            </Badge>
                            {skill.pluginId ? (
                              <Badge variant="secondary" size="sm">
                                {skill.pluginId}
                              </Badge>
                            ) : null}
                            {(skill.assetCount ?? 0) > 0 ? (
                              <Badge variant="outline" size="sm">
                                {gt("{count, plural, one {{count} file} other {{count} files}}", {
                                  count: skill.assetCount ?? 0,
                                })}
                              </Badge>
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {skill.description ||
                              (entry.syncedProviders.length > 0
                                ? entry.syncedProviders
                                    .map((p) => p.providerDisplayName)
                                    .join(" · ")
                                : `/${skill.slug}`)}
                          </p>
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {skill.pluginId ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt("Manage owning package")}
                            onClick={() => openPackageManager(skill.pluginId!)}
                          >
                            <PackageIcon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                        {!skill.pluginId && canCreateAnySkill ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt("Edit skill")}
                            onClick={() => void openEditManagedSkillDialog(skill)}
                          >
                            <PencilIcon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                        {canCreateAnySkill ? (
                          <Switch
                            size="sm"
                            checked={skill.enabled}
                            onCheckedChange={(checked) =>
                              void handleToggleManagedSkill(skill, checked)
                            }
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </WorkSection>
          ) : null}

          {reconciledSkills.scopeCounts.all === 0 ? (
            <Empty size="compact">
              <EmptyHeader className="max-w-md">
                <EmptyMedia variant="icon">
                  <PuzzleIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No skills discovered yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Create a personal or project SKILL.md workflow, or import a package so it syncs
                    across all assistants automatically.
                  </T>
                </EmptyDescription>
                <div className="mt-4 flex justify-center gap-2">
                  {canCreateAnySkill ? (
                    <Button size="pill" variant="secondary" onClick={openCreateSkillDialog}>
                      <PlusIcon className="size-3.5" aria-hidden />
                      <T>New skill</T>
                    </Button>
                  ) : null}
                  {canManagePackages ? (
                    <Button
                      size="pill"
                      variant="secondary"
                      onClick={() => setImportPackageOpen(true)}
                    >
                      <PackageIcon className="size-3.5" aria-hidden />
                      <T>Import package</T>
                    </Button>
                  ) : null}
                  <Button
                    size="pill"
                    variant="secondary"
                    onClick={() => void navigate({ to: "/settings/providers" })}
                  >
                    <T>Configure assistants</T>
                  </Button>
                </div>
              </EmptyHeader>
            </Empty>
          ) : filteredSkills.totalCount === 0 ? (
            <div className="flex flex-col items-center gap-3 py-14 text-center">
              <p className="text-sm text-muted-foreground">
                <T>No matching skills</T>
              </p>
              <Button
                size="pill"
                variant="secondary"
                onClick={() => {
                  setQuery("");
                  setScopeFilter("all");
                  setProviderFilter(ALL_PROVIDERS_VALUE);
                }}
              >
                <T>Reset filters</T>
              </Button>
            </div>
          ) : filteredSkills.discovered.length > 0 ? (
            <section className="space-y-4">
              <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {gt(
                    "{count, plural, one {{count} discovered skill} other {{count} discovered skills}}",
                    {
                      count: filteredSkills.discovered.length,
                    },
                  )}
                </span>
              </div>
              <div
                data-testid="customize-skills-grid"
                className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2"
              >
                {filteredSkills.discovered.map((entry) => {
                  const providerLabel = entry.providers
                    .map((provider) => provider.providerDisplayName)
                    .join(" · ");
                  const subtitle =
                    entry.skill.shortDescription?.trim() ||
                    entry.skill.description?.trim() ||
                    `${providerLabel} · ${sourceLabels[entry.sourceKind]}`;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setSelectedSkillId(entry.id)}
                      className="group flex min-w-0 cursor-pointer items-center gap-3.5 rounded-2xl px-3 py-3 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <SkillIcon
                        skill={entry.skill}
                        environmentId={entry.environmentId}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">
                          {humanizeSkillDisplayName(entry.skill)}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</p>
                      </div>
                      <CheckIcon
                        className="size-3.5 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground"
                        aria-hidden
                      />
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </WorkPageShell>
  );
}
