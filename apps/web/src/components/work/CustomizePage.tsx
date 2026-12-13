import { useAtomValue } from "@effect/atom-react";
import {
  applySkillGroups,
  buildInstallSkillPrompt,
  filterCustomizeSkills,
  formatExclusiveSkillGroupKey,
  formatSharedSkillGroupKey,
  humanizeSkillDisplayName,
  INSTALL_SKILL_SLUG,
  reconcileCustomizeSkills,
  resolveManagedSkillSourceKind,
  resolveSkillLaunchModelSelection,
  SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD,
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
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  MessageSquareIcon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  PuzzleIcon,
  SettingsIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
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
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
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
  WorkSearchInput,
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

const SHARED_PROVIDERS_VALUE = "__shared_providers__";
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
  const locale = useLocale();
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
  const [providerFilter, setProviderFilter] = useState<string>(SHARED_PROVIDERS_VALUE);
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
  const [installSkillDialogOpen, setInstallSkillDialogOpen] = useState(false);
  const [installSkillSource, setInstallSkillSource] = useState("");
  const [installSkillScope, setInstallSkillScope] = useState<ManagedSkillScope>("personal");
  const [installSkillSpaceKey, setInstallSkillSpaceKey] = useState<string>("");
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
  const [groupExpandedOverrides, setGroupExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});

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
          input: {
            spaceRoots: activeEnvSpaceRoots,
            ...(locale ? { locale } : {}),
          },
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
  const skillGroups = managedSkillsQuery.data?.skillGroups ?? null;
  const skillGroupsPending = managedSkillsQuery.data?.skillGroupsPending === true;
  const refreshManagedSkills = managedSkillsQuery.refresh;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes once background server-side skill grouping finishes while Skills is visible
  useEffect(() => {
    if (tab !== "skills" || !skillGroupsPending || managedSkillsQuery.isPending) return;
    const timer = window.setInterval(() => {
      refreshManagedSkills();
    }, 2_500);
    return () => {
      window.clearInterval(timer);
    };
  }, [tab, skillGroupsPending, managedSkillsQuery.isPending, refreshManagedSkills]);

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
    providerFilter !== SHARED_PROVIDERS_VALUE && skillProviderNames.includes(providerFilter)
      ? providerFilter
      : null;

  const filteredSkills = filterCustomizeSkills(reconciledSkills, {
    scope: scopeFilter,
    providerDisplayName: effectiveProviderFilter,
    query,
  });

  const activeEnvProviders = activeEnvId ? (providersByEnvironment.get(activeEnvId) ?? []) : [];
  const allDiscoveredSkills = [
    ...reconciledSkills.userDiscovered,
    ...reconciledSkills.providerExclusive,
  ];
  const activeDiscoveredSkill: ReconciledDiscoveredSkill | null =
    selectedSkillId !== null
      ? (allDiscoveredSkills.find((entry) => entry.id === selectedSkillId) ?? null)
      : null;

  const activeDiscoveredSpaces = activeDiscoveredSkill
    ? realSpaces.filter((space) =>
        space.group.memberProjects.some(
          (member) => member.environmentId === activeDiscoveredSkill.environmentId,
        ),
      )
    : realSpaces;
  const selectableSpacesForDiscovered =
    activeDiscoveredSpaces.length > 0 ? activeDiscoveredSpaces : realSpaces;
  const resolvedSpaceForDiscovered =
    selectableSpacesForDiscovered.find((space) => space.routeProjectKey === selectedSpaceKey) ??
    selectableSpacesForDiscovered.find((space) => space.group.pinned) ??
    selectableSpacesForDiscovered[0] ??
    null;

  const activeDiscoveredLaunch = activeDiscoveredSkill?.exclusiveProvider
    ? resolveSkillLaunchModelSelection({
        providers:
          providersByEnvironment.get(activeDiscoveredSkill.environmentId) ?? activeEnvProviders,
        exclusiveProviderInstanceId: activeDiscoveredSkill.exclusiveProvider.providerInstanceId,
      })
    : null;
  const isExclusiveSkillUnavailable = activeDiscoveredLaunch?.unavailableExclusiveProvider === true;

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
    app: gt("Exclusive"),
    repo: gt("Project"),
    project: gt("Project"),
    personal: gt("Global"),
    system: gt("Exclusive"),
    other: gt("Local"),
  } as const;

  const scopeOptions = (
    [
      { value: "all", label: gt("All"), count: reconciledSkills.scopeCounts.all },
      { value: "anywork", label: gt("AnyWork"), count: reconciledSkills.scopeCounts.anywork },
      { value: "user", label: gt("My skills"), count: reconciledSkills.scopeCounts.user },
    ] as const
  ).filter((option) => option.value === "all" || option.count > 0);
  const showAssistantFilter =
    skillProviderNames.length > 0 &&
    (skillProviderNames.length > 1 || reconciledSkills.providerExclusive.length > 0);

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

  const handleUseSkillSlugInChat = (
    skillSlug: string,
    options?: {
      readonly spaceOverrideKey?: string | null;
      readonly environmentId?: EnvironmentId | null;
      readonly exclusiveProviderInstanceId?: ProviderInstanceId | null;
      readonly exclusiveProviderDisplayName?: string;
      readonly supportedProviderInstanceIds?: ReadonlyArray<ProviderInstanceId>;
    },
  ) => {
    const preferredEnvId = options?.environmentId ?? activeEnvId;
    const targetSpace =
      realSpaces.find((space) => space.routeProjectKey === options?.spaceOverrideKey) ??
      (preferredEnvId
        ? realSpaces.find((space) =>
            space.group.memberProjects.some((member) => member.environmentId === preferredEnvId),
          )
        : undefined) ??
      activeSpaceForSkill;
    const targetMember =
      (targetSpace && preferredEnvId
        ? targetSpace.group.memberProjects.find((member) => member.environmentId === preferredEnvId)
        : undefined) ??
      (targetSpace ? resolvePrimaryProjectGroupMember(targetSpace.group) : null) ??
      (preferredEnvId
        ? projects.find(
            (project) => project.archivedAt == null && project.environmentId === preferredEnvId,
          )
        : undefined) ??
      projects.find((project) => project.archivedAt == null) ??
      null;
    if (!targetMember) {
      void navigate({ to: "/spaces" });
      return;
    }
    const targetProviders =
      providersByEnvironment.get(targetMember.environmentId) ?? activeEnvProviders;
    const draftState = useComposerDraftStore.getState();
    const launchSelection = resolveSkillLaunchModelSelection({
      providers: targetProviders,
      exclusiveProviderInstanceId: options?.exclusiveProviderInstanceId ?? null,
      ...(options?.supportedProviderInstanceIds
        ? { supportedProviderInstanceIds: options.supportedProviderInstanceIds }
        : {}),
      currentProviderInstanceId: draftState.stickyActiveProvider,
      preferredByProvider: draftState.stickyModelSelectionByProvider,
    });
    if (launchSelection.unavailableExclusiveProvider) {
      toastManager.add({
        type: "error",
        title: gt("{provider} is currently unavailable", {
          provider: options?.exclusiveProviderDisplayName ?? gt("This assistant"),
        }),
        description: gt(
          "Enable and sign in to this assistant in Settings before running its skill.",
        ),
      });
      return;
    }
    void startNewThread(scopeProjectRef(targetMember.environmentId, targetMember.id), {
      prompt: `$${skillSlug} `,
      ...(launchSelection.modelSelection ? { modelSelection: launchSelection.modelSelection } : {}),
    });
  };

  const copySkillTrigger = async (skillId: string, skillName: string) => {
    const trigger = `$${skillName}`;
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

  const openInstallSkillDialog = () => {
    const preferredSpace =
      activeEnvSpaceOptions[0] ??
      (defaultSpace
        ? {
            routeProjectKey: defaultSpace.routeProjectKey,
          }
        : null);
    setInstallSkillSource("");
    setInstallSkillScope("personal");
    setInstallSkillSpaceKey(preferredSpace?.routeProjectKey ?? "");
    setInstallSkillDialogOpen(true);
  };

  const installSkillTargetSpace =
    activeEnvSpaceOptions.find((space) => space.routeProjectKey === installSkillSpaceKey) ??
    activeEnvSpaceOptions[0] ??
    null;

  const handleStartInstallSkillChat = () => {
    const targetSpaceKey =
      installSkillScope === "space" ? (installSkillTargetSpace?.routeProjectKey ?? null) : null;
    const preferredEnvId = activeEnvId;
    const targetSpace =
      realSpaces.find((space) => space.routeProjectKey === targetSpaceKey) ??
      (preferredEnvId
        ? realSpaces.find((space) =>
            space.group.memberProjects.some((member) => member.environmentId === preferredEnvId),
          )
        : undefined) ??
      activeSpaceForSkill;
    const targetMember =
      (targetSpace && preferredEnvId
        ? targetSpace.group.memberProjects.find((member) => member.environmentId === preferredEnvId)
        : undefined) ??
      (targetSpace ? resolvePrimaryProjectGroupMember(targetSpace.group) : null) ??
      (preferredEnvId
        ? projects.find(
            (project) => project.archivedAt == null && project.environmentId === preferredEnvId,
          )
        : undefined) ??
      projects.find((project) => project.archivedAt == null) ??
      null;
    if (!targetMember) {
      setInstallSkillDialogOpen(false);
      void navigate({ to: "/spaces" });
      return;
    }
    const targetProviders =
      providersByEnvironment.get(targetMember.environmentId) ?? activeEnvProviders;
    const draftState = useComposerDraftStore.getState();
    const launchSelection = resolveSkillLaunchModelSelection({
      providers: targetProviders,
      exclusiveProviderInstanceId: null,
      currentProviderInstanceId: draftState.stickyActiveProvider,
      preferredByProvider: draftState.stickyModelSelectionByProvider,
    });
    const prompt = buildInstallSkillPrompt({
      source: installSkillSource,
      scope: installSkillScope,
      ...(installSkillScope === "space" && installSkillTargetSpace
        ? {
            spaceRoot: installSkillTargetSpace.workspaceRoot,
            spaceName: installSkillTargetSpace.displayName,
          }
        : {}),
    });
    setInstallSkillDialogOpen(false);
    setInstallSkillSource("");
    void startNewThread(scopeProjectRef(targetMember.environmentId, targetMember.id), {
      prompt,
      ...(launchSelection.modelSelection ? { modelSelection: launchSelection.modelSelection } : {}),
    });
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
        ...(skill.origin ? { origin: skill.origin } : {}),
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
        ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
      },
    });
    if (reqId === managedSkillDetailReqRef.current && result._tag === "Success") {
      setSelectedManagedSkillDetail(result.value);
    }
  };

  const openEditManagedSkillDialog = async (skill: ManagedSkillSummary) => {
    if (!activeEnvId || resolveManagedSkillSourceKind(skill) !== "managed") return;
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
            gt("Overwrite existing skill ${slug}?", { slug: createSlug }),
          )) ?? window.confirm(gt("Overwrite existing skill ${slug}?", { slug: createSlug }));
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
        title: gt("Saved skill ${slug}", { slug: result.value.slug }),
        description:
          result.value.projectedPaths.length > 0
            ? gt("Synced across assistants automatically.")
            : gt("Stored at {path}.", { path: result.value.filePath }),
      });
    }
  };

  const handleToggleManagedSkill = async (skill: ManagedSkillSummary, enabled: boolean) => {
    if (!activeEnvId) return;
    if (skill.scope === "personal" && !canWritePersonalSkills) return;
    const result = await setManagedSkillEnabled({
      environmentId: activeEnvId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.origin ? { origin: skill.origin } : {}),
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
    const sourceKind = resolveManagedSkillSourceKind(skill);
    if (!activeEnvId || (sourceKind !== "managed" && sourceKind !== "shared")) return;
    if (skill.scope === "personal" && !canWritePersonalSkills) return;
    const confirmMessage =
      sourceKind === "shared"
        ? gt(
            "Delete skill ${slug} from ~/.agents/skills? Any linked assistant entry pointing to it will also be removed.",
            { slug: skill.slug },
          )
        : gt("Delete skill ${slug}? Its cross-assistant synced copies will also be removed.", {
            slug: skill.slug,
          });
    const confirmed =
      (await requestConfirmDialog(confirmMessage)) ?? window.confirm(confirmMessage);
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
        title: gt("Deleted skill ${slug}", { slug: skill.slug }),
      });
    }
  };

  const liveSelectedManagedEntry = selectedManagedEntry
    ? ([...reconciledSkills.anywork, ...reconciledSkills.userManaged].find(
        (candidate) => candidate.skill.id === selectedManagedEntry.skill.id,
      ) ?? selectedManagedEntry)
    : null;
  const selectedManagedSkill = liveSelectedManagedEntry?.skill ?? null;
  const selectedManagedSourceKind = selectedManagedSkill
    ? resolveManagedSkillSourceKind(selectedManagedSkill)
    : null;

  const hasSearchQuery = query.trim().length > 0;
  const minVisibleGroupSize = hasSearchQuery ? 1 : 2;

  const isSkillGroupExpanded = (groupKey: string, itemCount: number): boolean => {
    if (hasSearchQuery) return true;
    const override = groupExpandedOverrides[groupKey];
    if (override !== undefined) return override;
    return itemCount <= SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD;
  };

  const toggleSkillGroupExpanded = (groupKey: string, itemCount: number): void => {
    setGroupExpandedOverrides((prev) => {
      const current = prev[groupKey] ?? itemCount <= SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD;
      return { ...prev, [groupKey]: !current };
    });
  };

  const renderManagedSkillCard = (entry: ReconciledManagedSkill) => {
    const skill = entry.skill;
    return (
      <div
        key={skill.id}
        className="flex min-w-0 items-center gap-3 rounded-2xl border border-border/60 bg-card/75 px-3.5 py-3 shadow-xs/5"
      >
        <button
          type="button"
          onClick={() => void openManagedSkillDetail(entry)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                {skill.scope === "personal" ? <T>Global</T> : <T>Project</T>}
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
              {skill.description || `$${skill.slug}`}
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
          {resolveManagedSkillSourceKind(skill) === "managed" && canCreateAnySkill ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Edit skill")}
              onClick={() => void openEditManagedSkillDialog(skill)}
            >
              <PencilIcon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
          {skill.scope === "personal" ? (
            canWritePersonalSkills ? (
              <Switch
                size="sm"
                aria-label={skill.displayName}
                checked={skill.enabled}
                onCheckedChange={(checked) => void handleToggleManagedSkill(skill, checked)}
              />
            ) : null
          ) : canCreateAnySkill ? (
            <Switch
              size="sm"
              aria-label={skill.displayName}
              checked={skill.enabled}
              onCheckedChange={(checked) => void handleToggleManagedSkill(skill, checked)}
            />
          ) : null}
        </div>
      </div>
    );
  };

  const renderDiscoveredSkillCard = (
    entry: ReconciledDiscoveredSkill,
    showSourceBadge: boolean,
  ) => {
    const subtitle =
      entry.skill.shortDescription?.trim() ||
      entry.skill.description?.trim() ||
      `$${entry.skill.name}`;
    return (
      <button
        key={entry.id}
        type="button"
        onClick={() => setSelectedSkillId(entry.id)}
        className="group flex min-w-0 cursor-pointer items-center gap-3 rounded-2xl border border-transparent px-3.5 py-3 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <SkillIcon skill={entry.skill} environmentId={entry.environmentId} size="md" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">
              {humanizeSkillDisplayName(entry.skill)}
            </span>
            {showSourceBadge ? (
              <Badge variant="outline" size="sm">
                {sourceLabels[entry.sourceKind]}
              </Badge>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <CheckIcon
          className="size-3.5 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground"
          aria-hidden
        />
      </button>
    );
  };

  const mySkillEntries = [
    ...filteredSkills.userManaged.map((entry) => ({
      kind: "managed" as const,
      entry,
      groupKey: formatSharedSkillGroupKey(entry.skill.slug),
    })),
    ...filteredSkills.userDiscovered.map((entry) => ({
      kind: "discovered" as const,
      entry,
      groupKey: formatSharedSkillGroupKey(entry.normalizedName),
    })),
  ];
  const groupedMySkills = applySkillGroups(mySkillEntries, (item) => item.groupKey, skillGroups, {
    minGroupSize: minVisibleGroupSize,
  });

  const exclusiveSkillSections = filteredSkills.providerExclusiveGroups.map((group) => {
    const groupedExclusive = applySkillGroups(
      group.skills,
      (entry) =>
        formatExclusiveSkillGroupKey(group.provider.providerInstanceId, entry.normalizedName),
      skillGroups,
      { minGroupSize: minVisibleGroupSize },
    );
    return (
      <WorkSection
        key={group.key}
        title={group.provider.providerDisplayName}
        titleAction={
          <Badge variant="outline" size="sm">
            <LockIcon className="size-3" aria-hidden />
            <T>Exclusive</T>
          </Badge>
        }
        headerAction={
          <span className="text-xs text-muted-foreground">
            {gt("{count, plural, one {{count} skill} other {{count} skills}}", {
              count: group.skills.length,
            })}
          </span>
        }
        surface="plain"
      >
        {groupedExclusive.groups.length === 0 ? (
          <div
            data-testid={`customize-provider-skills-${group.provider.providerInstanceId}`}
            className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border/50 pt-3 md:grid-cols-2"
          >
            {group.skills.map((entry) => renderDiscoveredSkillCard(entry, false))}
          </div>
        ) : (
          <div
            data-testid={`customize-provider-skills-${group.provider.providerInstanceId}`}
            className="flex flex-col gap-3 border-t border-border/50 pt-3"
          >
            {groupedExclusive.ungrouped.length > 0 ? (
              <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
                {groupedExclusive.ungrouped.map((entry) => renderDiscoveredSkillCard(entry, false))}
              </div>
            ) : null}
            {groupedExclusive.groups.map((subgroup) => {
              const toggleKey = `exclusive:${group.key}:${subgroup.name}`;
              const expanded = isSkillGroupExpanded(toggleKey, subgroup.items.length);
              return (
                <div key={toggleKey} className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleSkillGroupExpanded(toggleKey, subgroup.items.length)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/50 bg-muted/25 px-3 py-2 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {expanded ? (
                        <ChevronDownIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      ) : (
                        <ChevronRightIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      )}
                      <span className="truncate text-xs font-medium text-foreground">
                        {subgroup.name}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {subgroup.items.length}
                    </span>
                  </button>
                  {expanded ? (
                    <div className="grid grid-cols-1 gap-x-6 gap-y-2 pt-1 md:grid-cols-2">
                      {subgroup.items.map((entry) => renderDiscoveredSkillCard(entry, false))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </WorkSection>
    );
  });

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

          <Dialog open={installSkillDialogOpen} onOpenChange={setInstallSkillDialogOpen}>
            <DialogPopup className="max-w-lg">
              <DialogHeader>
                <DialogTitle>
                  <T>Install skill with agent</T>
                </DialogTitle>
                <DialogDescription>
                  {gt(
                    "Start a guided chat using ${slug}. The agent inspects the source, installs into ~/.agents/skills (synced across assistants), checks dependencies, and verifies the setup.",
                    { slug: INSTALL_SKILL_SLUG },
                  )}
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-3.5">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Repository URL or skill name</T>
                    </label>
                    <Input
                      size="sm"
                      value={installSkillSource}
                      onChange={(event) => setInstallSkillSource(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleStartInstallSkillChat();
                        }
                      }}
                      placeholder={gt("https://github.com/org/my-skill")}
                    />
                    <p className="text-2xs text-muted-foreground">
                      <T>
                        Paste a GitHub URL, archive path, or short description. Leave blank to open
                        a prefilled chat draft.
                      </T>
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-foreground">
                        <T>Scope</T>
                      </label>
                      <Select
                        value={installSkillScope}
                        onValueChange={(value) => {
                          if (value === "personal" || value === "space") {
                            setInstallSkillScope(value);
                          }
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>
                            {installSkillScope === "personal"
                              ? gt("Global (all projects)")
                              : gt("Project only")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="personal">{gt("Global (all projects)")}</SelectItem>
                          {activeEnvSpaceOptions.length > 0 ? (
                            <SelectItem value="space">{gt("Project only")}</SelectItem>
                          ) : null}
                        </SelectPopup>
                      </Select>
                    </div>

                    {installSkillScope === "space" && activeEnvSpaceOptions.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-medium text-foreground">
                          <T>Project</T>
                        </label>
                        <Select
                          value={installSkillTargetSpace?.routeProjectKey ?? ""}
                          onValueChange={(value) => {
                            if (typeof value === "string") setInstallSkillSpaceKey(value);
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue>{installSkillTargetSpace?.displayName}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {activeEnvSpaceOptions.map((space) => (
                              <SelectItem key={space.routeProjectKey} value={space.routeProjectKey}>
                                {space.displayName}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button variant="outline" onClick={() => setInstallSkillDialogOpen(false)}>
                  <T>Cancel</T>
                </Button>
                <Button onClick={handleStartInstallSkillChat}>
                  <MessageSquareIcon className="size-3.5" aria-hidden />
                  <T>Start install chat</T>
                </Button>
              </DialogFooter>
            </DialogPopup>
          </Dialog>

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
                        <Button
                          key={tpl.id}
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setCreateName(tpl.name);
                            setCreateDescription(tpl.description);
                            setCreateInstructions(tpl.instructions);
                          }}
                        >
                          {tpl.label}
                        </Button>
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
                                ? gt("Global (all projects)")
                                : gt("Project only")}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {canWritePersonalSkills ? (
                              <SelectItem value="personal">
                                {gt("Global (all projects)")}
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
                          ? gt("${slug} · .agents/skills/{slug}/SKILL.md + .claude/skills", {
                              slug: createSlug,
                            })
                          : gt("${slug} · Global skill (synced across assistants)", {
                              slug: createSlug,
                            })}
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
                          {selectedManagedSourceKind === "office"
                            ? gt("Provided by AnyWork · synced across assistants")
                            : selectedManagedSourceKind === "bundled"
                              ? gt("Built into AnyWork · synced across assistants")
                              : selectedManagedSourceKind === "plugin" &&
                                  selectedManagedSkill.pluginId
                                ? gt("Imported from package {name}", {
                                    name: selectedManagedSkill.pluginId,
                                  })
                                : selectedManagedSourceKind === "shared"
                                  ? gt("Installed in ~/.agents/skills · synced across assistants")
                                  : selectedManagedSkill.scope === "personal"
                                    ? gt("Global skill · synced across assistants")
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
                      {selectedManagedSourceKind === "office" ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            <T>Managed by AnyWork Office runtime</T>
                          </span>
                          <div className="flex items-center gap-2">
                            {canWritePersonalSkills ? (
                              <Switch
                                size="sm"
                                aria-label={selectedManagedSkill.displayName}
                                checked={selectedManagedSkill.enabled}
                                onCheckedChange={(checked) =>
                                  void handleToggleManagedSkill(selectedManagedSkill, checked)
                                }
                              />
                            ) : null}
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                setSelectedManagedEntry(null);
                                setSelectedManagedSkillDetail(null);
                                void navigate({ to: "/settings/office" });
                              }}
                            >
                              <SettingsIcon className="size-3.5" aria-hidden />
                              <T>Office settings</T>
                            </Button>
                          </div>
                        </div>
                      ) : selectedManagedSourceKind === "bundled" ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            <T>Built into AnyWork</T>
                          </span>
                          {canWritePersonalSkills ? (
                            <Switch
                              size="sm"
                              aria-label={selectedManagedSkill.displayName}
                              checked={selectedManagedSkill.enabled}
                              onCheckedChange={(checked) =>
                                void handleToggleManagedSkill(selectedManagedSkill, checked)
                              }
                            />
                          ) : null}
                        </div>
                      ) : selectedManagedSkill.pluginId ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            {gt("Imported from package {name}", {
                              name: selectedManagedSkill.pluginId,
                            })}
                          </span>
                          <div className="flex items-center gap-2">
                            {(
                              selectedManagedSkill.scope === "personal"
                                ? canWritePersonalSkills
                                : canCreateAnySkill
                            ) ? (
                              <Switch
                                size="sm"
                                aria-label={selectedManagedSkill.displayName}
                                checked={selectedManagedSkill.enabled}
                                onCheckedChange={(checked) =>
                                  void handleToggleManagedSkill(selectedManagedSkill, checked)
                                }
                              />
                            ) : null}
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
                        </div>
                      ) : (
                          selectedManagedSkill.scope === "personal"
                            ? canWritePersonalSkills
                            : canCreateAnySkill
                        ) ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                          <span className="text-xs text-muted-foreground">
                            {selectedManagedSkill.enabled ? <T>Enabled</T> : <T>Disabled</T>}
                          </span>
                          <Switch
                            size="sm"
                            aria-label={selectedManagedSkill.displayName}
                            checked={selectedManagedSkill.enabled}
                            onCheckedChange={(checked) =>
                              void handleToggleManagedSkill(selectedManagedSkill, checked)
                            }
                          />
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Skill command</T>
                          </div>
                          <code className="block truncate font-mono text-xs text-foreground">
                            ${selectedManagedSkill.slug}
                          </code>
                        </div>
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
                      {liveSelectedManagedEntry &&
                      liveSelectedManagedEntry.syncedProviders.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Active in assistants</T>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {liveSelectedManagedEntry.syncedProviders.map((provider) => (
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
                    {selectedManagedSourceKind === "managed" &&
                    (selectedManagedSkill.scope === "personal"
                      ? canWritePersonalSkills
                      : canCreateAnySkill) ? (
                      <Button
                        variant="outline"
                        onClick={() => void openEditManagedSkillDialog(selectedManagedSkill)}
                      >
                        <PencilIcon className="size-3.5" aria-hidden />
                        <T>Edit</T>
                      </Button>
                    ) : null}
                    {(selectedManagedSourceKind === "managed" ||
                      selectedManagedSourceKind === "shared") &&
                    (selectedManagedSkill.scope === "personal"
                      ? canWritePersonalSkills
                      : canCreateAnySkill) ? (
                      <Button
                        variant="destructive-outline"
                        onClick={() => void handleDeleteManagedSkill(selectedManagedSkill)}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                        <T>Delete</T>
                      </Button>
                    ) : null}
                    <Button
                      onClick={() => {
                        const chosen = liveSelectedManagedEntry;
                        if (!chosen) return;
                        setSelectedManagedEntry(null);
                        setSelectedManagedSkillDetail(null);
                        handleUseSkillSlugInChat(chosen.skill.slug, {
                          environmentId: activeEnvId,
                          supportedProviderInstanceIds: chosen.syncedProviders.map(
                            (provider) => provider.providerInstanceId,
                          ),
                        });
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
                          {activeDiscoveredSkill.exclusiveProvider
                            ? `${activeDiscoveredSkill.exclusiveProvider.providerDisplayName} · ${sourceLabels[activeDiscoveredSkill.sourceKind]}`
                            : sourceLabels[activeDiscoveredSkill.sourceKind]}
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

                      {activeDiscoveredSkill.exclusiveProvider ? (
                        <div className="flex items-start gap-2.5 rounded-xl border border-border/55 bg-card/70 px-3 py-2.5">
                          <LockIcon
                            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {isExclusiveSkillUnavailable
                              ? gt(
                                  "{provider} is currently unavailable. Enable and sign in to it in Settings before using this skill.",
                                  {
                                    provider:
                                      activeDiscoveredSkill.exclusiveProvider.providerDisplayName,
                                  },
                                )
                              : gt(
                                  "Only available in {provider}. Opening a chat switches the assistant to {provider}.",
                                  {
                                    provider:
                                      activeDiscoveredSkill.exclusiveProvider.providerDisplayName,
                                  },
                                )}
                          </p>
                        </div>
                      ) : null}

                      <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="text-2xs font-medium text-muted-foreground">
                            <T>Skill command</T>
                          </div>
                          <code className="block truncate font-mono text-xs text-foreground">
                            ${activeDiscoveredSkill.skill.name}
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

                      {selectableSpacesForDiscovered.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <div className="text-xs font-medium text-foreground">
                            <T>Run in project</T>
                          </div>
                          <Select
                            value={resolvedSpaceForDiscovered?.routeProjectKey ?? ""}
                            onValueChange={(value) => {
                              if (typeof value === "string") setSelectedSpaceKey(value);
                            }}
                          >
                            <SelectTrigger size="sm">
                              <SelectValue>
                                {resolvedSpaceForDiscovered?.group.displayName ??
                                  gt("Choose a project")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="end" alignItemWithTrigger={false}>
                              {selectableSpacesForDiscovered.map((space) => (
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
                          {activeDiscoveredSkill.paths.length > 1 ? (
                            <T>Locations</T>
                          ) : (
                            <T>Location</T>
                          )}
                        </div>
                        <div className="space-y-0.5">
                          {activeDiscoveredSkill.paths.map((skillPath) => (
                            <p
                              key={skillPath}
                              className="break-all font-mono text-3xs text-muted-foreground"
                            >
                              {skillPath}
                            </p>
                          ))}
                        </div>
                      </div>
                    </div>
                  </DialogPanel>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setSelectedSkillId(null)}>
                      <T>Close</T>
                    </Button>
                    <Button
                      disabled={isExclusiveSkillUnavailable}
                      onClick={() => {
                        const chosen = activeDiscoveredSkill;
                        const spaceKey = resolvedSpaceForDiscovered?.routeProjectKey ?? null;
                        setSelectedSkillId(null);
                        handleUseSkillSlugInChat(chosen.skill.name, {
                          spaceOverrideKey: spaceKey,
                          environmentId: chosen.environmentId,
                          ...(chosen.exclusiveProvider
                            ? {
                                exclusiveProviderInstanceId:
                                  chosen.exclusiveProvider.providerInstanceId,
                                exclusiveProviderDisplayName:
                                  chosen.exclusiveProvider.providerDisplayName,
                              }
                            : {
                                supportedProviderInstanceIds: chosen.providers.map(
                                  (provider) => provider.providerInstanceId,
                                ),
                              }),
                        });
                      }}
                    >
                      <MessageSquareIcon className="size-3.5" aria-hidden />
                      {activeDiscoveredSkill.exclusiveProvider ? (
                        gt("Use in {provider}", {
                          provider: activeDiscoveredSkill.exclusiveProvider.providerDisplayName,
                        })
                      ) : (
                        <T>Use in chat</T>
                      )}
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
                <WorkSearchInput
                  value={query}
                  onChange={setQuery}
                  placeholder={gt("Search connectors…")}
                  ariaLabel={gt("Search connectors")}
                  clearLabel={gt("Clear search")}
                />
                {canManagePackages ? (
                  <>
                    <Menu>
                      <MenuTrigger render={<Button variant="outline" />}>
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
                    <Button onClick={() => connectorsActionsRef.current?.openAddCustom()}>
                      <T>Add custom</T>
                    </Button>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <WorkSearchInput
                  value={query}
                  onChange={setQuery}
                  placeholder={gt("Search skills…")}
                  ariaLabel={gt("Search skills")}
                  clearLabel={gt("Clear search")}
                />
                <Button variant="outline" onClick={openInstallSkillDialog}>
                  <BotIcon className="size-3.5" aria-hidden />
                  <T>Install with agent</T>
                </Button>
                {canCreateAnySkill ? (
                  <Button onClick={openCreateSkillDialog}>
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
              <Button size="sm" variant="outline" onClick={() => openPackageManager(null)}>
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
                    aria-label={gt("Skill source")}
                    value={[scopeFilter]}
                    onValueChange={(next) => {
                      const first = next[0];
                      if (first === "all" || first === "anywork" || first === "user") {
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
                {showAssistantFilter ? (
                  <WorkBreadcrumbFilter
                    value={effectiveProviderFilter ?? SHARED_PROVIDERS_VALUE}
                    label={effectiveProviderFilter ?? gt("Shared")}
                    ariaLabel={gt("Filter by assistant")}
                    separateFirst
                    options={[
                      { value: SHARED_PROVIDERS_VALUE, label: gt("Shared") },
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
          onQueryChange={(nextQuery) => {
            setQuery(nextQuery);
            updateSearch({ q: nextQuery || undefined });
          }}
          actionsRef={connectorsActionsRef}
          onOpenPackage={(packageId) => openPackageManager(packageId)}
          onDataChanged={refreshAllPluginData}
        />
      ) : (
        <div className="flex flex-col gap-8">
          {reconciledSkills.scopeCounts.all === 0 ? (
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <PuzzleIcon />
              </EmptyMedia>
              <EmptyHeader className="max-w-md">
                <EmptyTitle>
                  <T>No skills discovered yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Install a skill with an agent or create a SKILL.md workflow so it syncs across
                    all assistants automatically.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent className="max-w-md">
                <div className="flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="outline" onClick={openInstallSkillDialog}>
                    <BotIcon className="size-3.5" aria-hidden />
                    <T>Install with agent</T>
                  </Button>
                  {canCreateAnySkill ? (
                    <Button size="sm" variant="outline" onClick={openCreateSkillDialog}>
                      <PlusIcon className="size-3.5" aria-hidden />
                      <T>New skill</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void navigate({ to: "/settings/providers" })}
                  >
                    <T>Configure assistants</T>
                  </Button>
                </div>
              </EmptyContent>
            </Empty>
          ) : filteredSkills.totalCount === 0 ? (
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <PuzzleIcon />
              </EmptyMedia>
              <EmptyHeader className="max-w-md">
                <EmptyTitle>
                  <T>No matching skills</T>
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setQuery("");
                    setScopeFilter("all");
                    setProviderFilter(SHARED_PROVIDERS_VALUE);
                  }}
                >
                  <T>Reset filters</T>
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <>
              {effectiveProviderFilter !== null ? exclusiveSkillSections : null}
              {filteredSkills.anywork.length > 0 ? (
                <WorkSection
                  title={<T>Provided by AnyWork</T>}
                  headerAction={
                    <span className="text-xs text-muted-foreground">
                      {gt("{count, plural, one {{count} skill} other {{count} skills}}", {
                        count: filteredSkills.anywork.length,
                      })}
                    </span>
                  }
                  surface="plain"
                >
                  <div
                    data-testid="customize-anywork-skills-grid"
                    className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border/50 pt-3 md:grid-cols-2"
                  >
                    {filteredSkills.anywork.map((entry) => {
                      const skill = entry.skill;
                      return (
                        <div
                          key={skill.id}
                          className="flex min-w-0 items-center gap-3 rounded-2xl border border-border/60 bg-card/75 px-3.5 py-3 shadow-xs/5"
                        >
                          <button
                            type="button"
                            onClick={() => void openManagedSkillDetail(entry)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {skill.description || `$${skill.slug}`}
                              </p>
                            </div>
                          </button>
                          {canWritePersonalSkills ? (
                            <Switch
                              size="sm"
                              aria-label={skill.displayName}
                              checked={skill.enabled}
                              onCheckedChange={(checked) =>
                                void handleToggleManagedSkill(skill, checked)
                              }
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </WorkSection>
              ) : null}

              {filteredSkills.userManaged.length > 0 || filteredSkills.userDiscovered.length > 0 ? (
                <WorkSection
                  title={<T>My skills</T>}
                  headerAction={
                    <span className="text-xs text-muted-foreground">
                      {gt("{count, plural, one {{count} skill} other {{count} skills}}", {
                        count:
                          filteredSkills.userManaged.length + filteredSkills.userDiscovered.length,
                      })}
                    </span>
                  }
                  surface="plain"
                >
                  <div className="flex flex-col gap-3 border-t border-border/50 pt-3">
                    {groupedMySkills.groups.length === 0 ? (
                      <>
                        {filteredSkills.userManaged.length > 0 ? (
                          <div
                            data-testid="customize-user-managed-skills-grid"
                            className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2"
                          >
                            {filteredSkills.userManaged.map(renderManagedSkillCard)}
                          </div>
                        ) : null}

                        {filteredSkills.userDiscovered.length > 0 ? (
                          <div
                            data-testid="customize-skills-grid"
                            className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2"
                          >
                            {filteredSkills.userDiscovered.map((entry) =>
                              renderDiscoveredSkillCard(entry, true),
                            )}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <div data-testid="customize-skills-grid" className="flex flex-col gap-3">
                        {groupedMySkills.ungrouped.length > 0 ? (
                          <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
                            {groupedMySkills.ungrouped.map((item) =>
                              item.kind === "managed"
                                ? renderManagedSkillCard(item.entry)
                                : renderDiscoveredSkillCard(item.entry, true),
                            )}
                          </div>
                        ) : null}
                        {groupedMySkills.groups.map((subgroup) => {
                          const toggleKey = `shared:${subgroup.name}`;
                          const expanded = isSkillGroupExpanded(toggleKey, subgroup.items.length);
                          return (
                            <div key={toggleKey} className="flex flex-col gap-1.5">
                              <button
                                type="button"
                                aria-expanded={expanded}
                                onClick={() =>
                                  toggleSkillGroupExpanded(toggleKey, subgroup.items.length)
                                }
                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/50 bg-muted/25 px-3 py-2 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  {expanded ? (
                                    <ChevronDownIcon
                                      className="size-3.5 shrink-0 text-muted-foreground"
                                      aria-hidden
                                    />
                                  ) : (
                                    <ChevronRightIcon
                                      className="size-3.5 shrink-0 text-muted-foreground"
                                      aria-hidden
                                    />
                                  )}
                                  <span className="truncate text-xs font-medium text-foreground">
                                    {subgroup.name}
                                  </span>
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                  {subgroup.items.length}
                                </span>
                              </button>
                              {expanded ? (
                                <div className="grid grid-cols-1 gap-x-6 gap-y-2 pt-1 md:grid-cols-2">
                                  {subgroup.items.map((item) =>
                                    item.kind === "managed"
                                      ? renderManagedSkillCard(item.entry)
                                      : renderDiscoveredSkillCard(item.entry, true),
                                  )}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </WorkSection>
              ) : null}

              {effectiveProviderFilter === null ? exclusiveSkillSections : null}
            </>
          )}
        </div>
      )}
    </WorkPageShell>
  );
}
