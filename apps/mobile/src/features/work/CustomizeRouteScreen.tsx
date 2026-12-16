import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  applySkillGroups,
  buildInstallSkillPrompt,
  filterCustomizeSkills,
  formatExclusiveSkillGroupKey,
  formatSharedSkillGroupKey,
  humanizeSkillDisplayName,
  INSTALL_SKILL_SLUG,
  normalizeCustomizeTab,
  reconcileCustomizeSkills,
  resolveManagedSkillSourceKind,
  resolveSkillLaunchModelSelection,
  SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD,
  type CustomizeTab,
  type SkillScopeFilter,
} from "@t3tools/client-runtime/customize-skills";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  dedupeRegistryAgainstCatalog,
  expandUrlTemplate,
  formatCommandPreview,
  formatCompactStarCount,
  hasUnresolvedTemplateVariable,
  initialFieldValues,
  matchInstalledCatalogConnector,
  matchInstalledRegistryConnector,
  OFFICIAL_REGISTRY_MIN_QUERY_CHARS,
  primaryRegistryDocsUrl,
  slugifyConnectorId,
  splitFieldValues,
  stripBearerPrefix,
  suggestRegistryConnectorId,
  unicodeCharLength,
} from "@t3tools/client-runtime/mcp-registry";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type DiscoveredLocalMcpConnector,
  type EnvironmentId,
  type ManagedSkillScope,
  type ManagedSkillSummary,
  type McpConnectorAuthMode,
  type McpConnectorCatalogEntry,
  type McpConnectorId,
  type McpConnectorUpsertInput,
  type McpConnectorView,
  type McpLocalConfigSource,
  type McpRegistryInstallOption,
  type McpRegistrySearchWarning,
  type McpRegistryServerEntry,
  type McpRegistrySource,
  type McpRegistryTransportFilter,
  type McpRegistryTrustTier,
  type PluginId,
  type PluginPackageView,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Clipboard from "expo-clipboard";
import { useGT, useLocale } from "gt-react-native";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView as HorizontalScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import {
  ScreenScrollView as ScrollView,
  ScreenScrollViewSurface,
} from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { pluginsEnvironment } from "../../state/plugins";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  updateComposerDraftSettings,
  useStickyComposerModelSelection,
} from "../../state/use-composer-drafts";
import { useWorkspaceState } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { ConnectorTileIcon } from "./ConnectorTileIcon";
import { isMobileScratchProject } from "./mobileWorkModel";
import { SkillTileIcon } from "./SkillTileIcon";

const MOBILE_COLLAPSED_BUILTIN_COUNT = 8;
const MOBILE_REGISTRY_PAGE_LIMIT = 24;
const MOBILE_COMMUNITY_SUGGESTIONS = ["filesystem", "postgres", "playwright", "firecrawl"] as const;

export type CustomizeRouteParams = {
  readonly tab?: string;
  readonly q?: string;
  readonly environmentId?: string;
  readonly pkg?: string;
};

function localConnectorSelectionKey(item: {
  readonly source: McpLocalConfigSource;
  readonly sourcePath: string;
  readonly name: string;
}): string {
  return `${item.source}:${item.sourcePath}:${item.name}`;
}

function connectorStatusTone(status: McpConnectorView["status"]): string {
  switch (status) {
    case "connected":
      return "bg-adaptive-emerald-600-400";
    case "auth_required":
      return "bg-warning-foreground";
    case "error":
      return "bg-danger-foreground";
    case "connecting":
      return "bg-adaptive-blue-500-400";
    case "disconnected":
      return "bg-foreground-muted/60";
    case "disabled":
      return "bg-foreground-muted/40";
  }
}

export function CustomizeRouteScreen({
  route,
}: StaticScreenProps<CustomizeRouteParams | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environments } = useWorkspaceState();
  const routeParams = route.params;
  const initialEnvId =
    typeof routeParams?.environmentId === "string" && routeParams.environmentId.trim().length > 0
      ? (routeParams.environmentId.trim() as EnvironmentId)
      : null;
  const initialTab = normalizeCustomizeTab(routeParams?.tab) ?? "connectors";
  const initialQuery = typeof routeParams?.q === "string" ? routeParams.q.trim() : "";
  const initialPackageId =
    typeof routeParams?.pkg === "string" && routeParams.pkg.trim().length > 0
      ? (routeParams.pkg.trim() as PluginId)
      : null;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(initialEnvId);
  const [section, setSection] = useState<CustomizeTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [refreshTick, setRefreshTick] = useState(0);

  const activeEnvironment =
    environments.find((env) => env.environmentId === selectedEnvId) ??
    environments.find((env) => env.connectionState === "connected") ??
    environments[0] ??
    null;

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.dispatch(StackActions.replace("Home"));
    }
  };

  const tabOptions: ReadonlyArray<{ readonly value: CustomizeTab; readonly label: string }> = [
    { value: "connectors", label: gt("Connectors") },
    { value: "skills", label: gt("Skills") },
  ];

  const filterHeader = (
    <View className="gap-2.5">
      <SegmentedControl
        size="compact"
        options={tabOptions}
        selected={section}
        onSelect={(next) => {
          setSection(next);
          setSearchQuery("");
        }}
      />
      {environments.length > 1 ? (
        <HorizontalScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="-mx-4"
          contentContainerClassName="items-center gap-2 px-4 py-0.5"
        >
          {environments.map((env) => (
            <Chip
              key={env.environmentId}
              label={env.environmentLabel}
              selected={activeEnvironment?.environmentId === env.environmentId}
              onPress={() => setSelectedEnvId(env.environmentId)}
            />
          ))}
        </HorizontalScrollView>
      ) : null}
    </View>
  );

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={gt("Customize")}
        onBack={handleBack}
        hideBottomBorder
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: section === "connectors" ? gt("Search connectors") : gt("Search skills"),
        }}
        refresh={{
          accessibilityLabel: gt("Refresh"),
          onPress: () => setRefreshTick((tick) => tick + 1),
        }}
      />
      <ScreenScrollViewSurface value="bg-screen">
        <ScreenContent surface="screen">
          {activeEnvironment === null ? (
            <View className="flex-1 items-center justify-center px-6">
              <EmptyState
                variant="plain"
                title={gt("No connected environment")}
                detail={gt("Connect to a T3 server to manage MCP connectors and skills.")}
              />
            </View>
          ) : (
            <CustomizeEnvironmentBody
              key={`${activeEnvironment.environmentId}:${refreshTick}`}
              environmentId={activeEnvironment.environmentId}
              environmentLabel={activeEnvironment.environmentLabel}
              section={section}
              searchQuery={searchQuery}
              initialPackageId={initialPackageId}
              bottomInset={insets.bottom}
              header={filterHeader}
              onNavigateToItem={(nextTab, nextQuery) => {
                setSection(nextTab);
                setSearchQuery(nextQuery);
              }}
            />
          )}
        </ScreenContent>
      </ScreenScrollViewSurface>
    </View>
  );
}

function CustomizeEnvironmentBody(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly section: CustomizeTab;
  readonly searchQuery: string;
  readonly initialPackageId: PluginId | null;
  readonly bottomInset: number;
  readonly header: ReactNode;
  readonly onNavigateToItem: (tab: CustomizeTab, query: string) => void;
}) {
  const {
    environmentId,
    environmentLabel,
    section,
    searchQuery,
    initialPackageId,
    bottomInset,
    header,
    onNavigateToItem,
  } = props;
  const gt = useGT();
  const locale = useLocale();
  const projects = useProjects();
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const selectDetail = useSelectWorkspaceDetail();
  const rippleStyle = useResolveClassNames("bg-subtle-strong");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [packagesSheetOpen, setPackagesSheetOpen] = useState(initialPackageId !== null);
  const [focusedPackageId, setFocusedPackageId] = useState<PluginId | null>(initialPackageId);
  const [oauthCallbackConnector, setOauthCallbackConnector] = useState<McpConnectorView | null>(
    null,
  );
  const [oauthDeviceFlow, setOauthDeviceFlow] = useState<{
    readonly connector: McpConnectorView;
    readonly flowId: string;
    readonly authorizationUrl: string;
    readonly verificationUri: string;
    readonly userCode: string;
    readonly waiting: boolean;
    readonly errorMessage?: string;
  } | null>(null);
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false);
  const activeDeviceFlowRef = useRef<{
    readonly connectorId: McpConnectorId;
    readonly flowId: string;
  } | null>(null);
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState("");
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [localCandidates, setLocalCandidates] = useState<
    ReadonlyArray<DiscoveredLocalMcpConnector>
  >([]);
  const [selectedLocalKeys, setSelectedLocalKeys] = useState<ReadonlyArray<string>>([]);
  const [localImportEnabled, setLocalImportEnabled] = useState(true);
  const [localImportOverwrite, setLocalImportOverwrite] = useState(false);
  const [installSkillSheetOpen, setInstallSkillSheetOpen] = useState(false);
  const [installSkillSource, setInstallSkillSource] = useState("");
  const [installSkillScope, setInstallSkillScope] = useState<ManagedSkillScope>("personal");
  const [installSkillProjectId, setInstallSkillProjectId] = useState<string>("");

  const envProjects = projects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        !project.archivedAt &&
        !isMobileScratchProject(project),
    )
    .sort((left, right) => {
      if (Boolean(left.pinnedAt) !== Boolean(right.pinnedAt)) {
        return left.pinnedAt ? -1 : 1;
      }
      return left.title.localeCompare(right.title, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    });

  const spaceRoots = envProjects.map((project) => project.workspaceRoot);

  const connectorsQuery = useEnvironmentQuery(
    pluginsEnvironment.connectorsLive({ environmentId, input: {} }),
  );
  const packagesQuery = useEnvironmentQuery(
    pluginsEnvironment.listPackages({ environmentId, input: { spaceRoots } }),
  );
  const skillsQuery = useEnvironmentQuery(
    pluginsEnvironment.listSkills({
      environmentId,
      input: {
        spaceRoots,
        ...(locale ? { locale } : {}),
      },
    }),
  );

  const canManageConnectors =
    useAtomValue(pluginsEnvironment.upsertConnector.permissionAtom(environmentId)) === true;
  const canWriteSkills =
    useAtomValue(pluginsEnvironment.upsertSkill.permissionAtom(environmentId)) === true;
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const isolateProviderMcpServers =
    serverSettings?.isolateProviderMcpServers ?? DEFAULT_SERVER_SETTINGS.isolateProviderMcpServers;
  const canUpdateSettings =
    useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId)) === true;

  const updateServerSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "update MCP isolation setting",
  );
  const upsertConnector = useAtomCommand(pluginsEnvironment.upsertConnector, "save MCP connector");
  const setConnectorEnabled = useAtomCommand(
    pluginsEnvironment.setConnectorEnabled,
    "toggle MCP connector",
  );
  const deleteConnector = useAtomCommand(
    pluginsEnvironment.deleteConnector,
    "delete MCP connector",
  );
  const refreshConnectors = useAtomCommand(
    pluginsEnvironment.refreshConnectors,
    "refresh MCP connectors",
  );
  const startOAuth = useAtomCommand(
    pluginsEnvironment.startConnectorOAuth,
    "start MCP connector OAuth",
  );
  const waitOAuth = useAtomCommand(pluginsEnvironment.waitConnectorOAuth, {
    label: "wait for MCP connector OAuth",
    reportFailure: false,
  });
  const cancelOAuth = useAtomCommand(
    pluginsEnvironment.cancelConnectorOAuth,
    "cancel MCP connector OAuth",
  );
  const completeOAuth = useAtomCommand(
    pluginsEnvironment.completeConnectorOAuth,
    "complete MCP connector OAuth",
  );
  const disconnectOAuth = useAtomCommand(
    pluginsEnvironment.disconnectConnectorOAuth,
    "disconnect MCP connector OAuth",
  );
  const discoverLocalConnectors = useAtomCommand(
    pluginsEnvironment.discoverLocalConnectors,
    "scan local CLI MCP configs",
  );
  const atomRegistry = useContext(RegistryContext);
  const importLocalConnectors = useAtomCommand(
    pluginsEnvironment.importLocalConnectors,
    "import local CLI MCP servers",
  );
  const searchRegistryConnectors = useAtomCommand(pluginsEnvironment.searchRegistryConnectors, {
    label: "search MCP marketplace",
    reportFailure: false,
  });

  const [marketplaceSource, setMarketplaceSource] = useState<McpRegistrySource>("github");
  const [transportFilter, setTransportFilter] = useState<McpRegistryTransportFilter>("all");
  const [showAllBuiltin, setShowAllBuiltin] = useState(false);
  const [registryEntries, setRegistryEntries] = useState<ReadonlyArray<McpRegistryServerEntry>>([]);
  const [registryNextCursor, setRegistryNextCursor] = useState<string | undefined>(undefined);
  const [registryTotalCount, setRegistryTotalCount] = useState<number | undefined>(undefined);
  const [registryWarning, setRegistryWarning] = useState<McpRegistrySearchWarning | undefined>(
    undefined,
  );
  const [registryStale, setRegistryStale] = useState(false);
  const [registryError, setRegistryError] = useState(false);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryLoadingMore, setRegistryLoadingMore] = useState(false);
  const [registryHasFetched, setRegistryHasFetched] = useState(false);
  const registryRequestIdRef = useRef(0);

  const [pendingRegistryEntry, setPendingRegistryEntry] = useState<McpRegistryServerEntry | null>(
    null,
  );
  const [pendingOptionIndex, setPendingOptionIndex] = useState(0);
  const [pendingConnName, setPendingConnName] = useState("");
  const [pendingConnId, setPendingConnId] = useState("");
  const [pendingAuthMode, setPendingAuthMode] = useState<McpConnectorAuthMode>("oauth");
  const [pendingBearerToken, setPendingBearerToken] = useState("");
  const [pendingUrlVars, setPendingUrlVars] = useState<Record<string, string>>({});
  const [pendingHeaderValues, setPendingHeaderValues] = useState<Record<string, string>>({});
  const [pendingEnvValues, setPendingEnvValues] = useState<Record<string, string>>({});
  const [savingRegistryEntry, setSavingRegistryEntry] = useState(false);

  const setPackageEnabled = useAtomCommand(
    pluginsEnvironment.setPackageEnabled,
    "toggle plugin package",
  );
  const refreshPackage = useAtomCommand(
    pluginsEnvironment.refreshPackage,
    "refresh plugin package",
  );
  const deletePackage = useAtomCommand(
    pluginsEnvironment.deletePackage,
    "uninstall plugin package",
  );

  const setSkillEnabled = useAtomCommand(pluginsEnvironment.setSkillEnabled, "toggle skill");
  const deleteSkill = useAtomCommand(pluginsEnvironment.deleteSkill, "delete skill");
  const [skillGroupExpandedOverrides, setSkillGroupExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});

  const connectors = connectorsQuery.data?.connectors ?? [];
  const catalog = connectorsQuery.data?.catalog ?? [];
  const packages = packagesQuery.data?.packages ?? [];
  const managedSkills = skillsQuery.data?.skills ?? [];
  const skillGroups = skillsQuery.data?.skillGroups ?? null;
  const skillGroupsPending = skillsQuery.data?.skillGroupsPending === true;
  const refreshSkills = skillsQuery.refresh;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes once background server-side skill grouping finishes while Skills is visible
  useEffect(() => {
    if (section !== "skills" || !skillGroupsPending || skillsQuery.isPending) return;
    const timer = setInterval(() => {
      refreshSkills();
    }, 2_500);
    return () => {
      clearInterval(timer);
    };
  }, [section, skillGroupsPending, skillsQuery.isPending, refreshSkills]);

  const trimmedSearchQuery = searchQuery.trim();
  const query = trimmedSearchQuery.toLowerCase();
  const searchCharCount = unicodeCharLength(trimmedSearchQuery);
  const officialNeedsMoreChars =
    marketplaceSource === "official" &&
    searchCharCount > 0 &&
    searchCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS;
  const officialAwaitingQuery = marketplaceSource === "official" && searchCharCount === 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages debounced timer for remote MCP registry query and clears it on unmount
  useEffect(() => {
    if (section !== "connectors") return;
    if (marketplaceSource === "official" && searchCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS) {
      return;
    }
    const requestId = ++registryRequestIdRef.current;
    const delayMs = trimmedSearchQuery.length === 0 ? 0 : 300;
    const timer = setTimeout(() => {
      setRegistryLoading(true);
      setRegistryError(false);
      void runAtomCommand(
        atomRegistry,
        pluginsEnvironment.searchRegistryConnectors,
        {
          environmentId,
          input: {
            source: marketplaceSource,
            ...(trimmedSearchQuery.length > 0 ? { query: trimmedSearchQuery } : {}),
            transport: transportFilter,
            limit: MOBILE_REGISTRY_PAGE_LIMIT,
          },
        },
        { label: "search MCP marketplace", reportFailure: false },
      ).then((result) => {
        if (registryRequestIdRef.current !== requestId) return;
        setRegistryLoading(false);
        setRegistryHasFetched(true);
        if (result._tag === "Success") {
          setRegistryEntries(result.value.entries);
          setRegistryNextCursor(result.value.nextCursor);
          setRegistryTotalCount(result.value.totalCount);
          setRegistryWarning(result.value.warning);
          setRegistryStale(result.value.stale === true);
          setRegistryError(false);
        } else {
          setRegistryEntries([]);
          setRegistryNextCursor(undefined);
          setRegistryTotalCount(undefined);
          setRegistryWarning(undefined);
          setRegistryStale(false);
          setRegistryError(true);
        }
      });
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [
    atomRegistry,
    environmentId,
    section,
    marketplaceSource,
    transportFilter,
    trimmedSearchQuery,
    searchCharCount,
  ]);

  const handleSelectMarketplaceSource = (next: McpRegistrySource) => {
    if (next === marketplaceSource) return;
    registryRequestIdRef.current++;
    setMarketplaceSource(next);
    setRegistryEntries([]);
    setRegistryNextCursor(undefined);
    setRegistryTotalCount(undefined);
    setRegistryWarning(undefined);
    setRegistryStale(false);
    setRegistryError(false);
    setRegistryLoading(false);
    setRegistryHasFetched(false);
  };

  const handleSelectTransportFilter = (next: McpRegistryTransportFilter) => {
    if (next === transportFilter) return;
    registryRequestIdRef.current++;
    setTransportFilter(next);
    setRegistryEntries([]);
    setRegistryNextCursor(undefined);
    setRegistryWarning(undefined);
    setRegistryError(false);
    setRegistryLoading(false);
    setRegistryHasFetched(false);
  };

  const handleRefreshMarketplace = async () => {
    if (registryLoading) return;
    if (marketplaceSource === "official" && searchCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS) {
      return;
    }
    const requestId = ++registryRequestIdRef.current;
    setRegistryLoading(true);
    setRegistryError(false);
    const result = await searchRegistryConnectors({
      environmentId,
      input: {
        source: marketplaceSource,
        ...(trimmedSearchQuery.length > 0 ? { query: trimmedSearchQuery } : {}),
        transport: transportFilter,
        limit: MOBILE_REGISTRY_PAGE_LIMIT,
        forceRefresh: true,
      },
    });
    if (registryRequestIdRef.current !== requestId) return;
    setRegistryLoading(false);
    setRegistryHasFetched(true);
    if (result._tag === "Success") {
      setRegistryEntries(result.value.entries);
      setRegistryNextCursor(result.value.nextCursor);
      setRegistryTotalCount(result.value.totalCount);
      setRegistryWarning(result.value.warning);
      setRegistryStale(result.value.stale === true);
      setRegistryError(false);
    } else {
      setRegistryEntries([]);
      setRegistryNextCursor(undefined);
      setRegistryTotalCount(undefined);
      setRegistryWarning(undefined);
      setRegistryStale(false);
      setRegistryError(true);
    }
  };

  const handleLoadMoreRegistry = async () => {
    if (!registryNextCursor || registryLoadingMore || registryLoading) return;
    const requestId = registryRequestIdRef.current;
    setRegistryLoadingMore(true);
    const result = await searchRegistryConnectors({
      environmentId,
      input: {
        source: marketplaceSource,
        ...(trimmedSearchQuery.length > 0 ? { query: trimmedSearchQuery } : {}),
        transport: transportFilter,
        cursor: registryNextCursor,
        limit: MOBILE_REGISTRY_PAGE_LIMIT,
      },
    });
    if (registryRequestIdRef.current !== requestId) return;
    setRegistryLoadingMore(false);
    if (result._tag === "Success") {
      setRegistryEntries((current) => {
        const seen = new Set(current.map((entry) => entry.serverName));
        const appended = result.value.entries.filter((entry) => !seen.has(entry.serverName));
        return [...current, ...appended];
      });
      setRegistryNextCursor(result.value.nextCursor);
      if (result.value.totalCount !== undefined) {
        setRegistryTotalCount(result.value.totalCount);
      }
      setRegistryWarning(result.value.warning);
      setRegistryStale(result.value.stale === true);
    } else {
      setErrorMessage(gt("Could not load more MCP servers."));
    }
  };

  const filteredConnectors = connectors.filter((c) => {
    if (!query) return true;
    return `${c.name} ${c.id} ${c.description ?? ""} ${c.pluginId ?? ""} ${c.registryServerName ?? ""}`
      .toLowerCase()
      .includes(query);
  });
  const filteredCatalog =
    marketplaceSource === "github" && transportFilter !== "local"
      ? catalog.filter((entry) => {
          if (!query) return true;
          return `${entry.name} ${entry.id} ${entry.description} ${entry.category}`
            .toLowerCase()
            .includes(query);
        })
      : [];
  const shouldExpandAllBuiltin = showAllBuiltin || query.length > 0 || registryError;
  const visibleBuiltinCatalog = shouldExpandAllBuiltin
    ? filteredCatalog
    : filteredCatalog.slice(0, MOBILE_COLLAPSED_BUILTIN_COUNT);
  const dedupedRegistryEntries =
    marketplaceSource === "github"
      ? dedupeRegistryAgainstCatalog(registryEntries, visibleBuiltinCatalog)
      : registryEntries;

  const applyPendingRegistryOption = (entry: McpRegistryServerEntry, optionIndex: number) => {
    const option = entry.installOptions[optionIndex] ?? entry.installOptions[0];
    if (!option) return;
    setPendingOptionIndex(optionIndex);
    if (option.kind === "http") {
      setPendingAuthMode(option.suggestedAuthMode);
      setPendingBearerToken("");
      setPendingUrlVars(initialFieldValues(option.urlVariables));
      setPendingHeaderValues(initialFieldValues(option.headers));
      setPendingEnvValues({});
    } else {
      setPendingAuthMode("none");
      setPendingBearerToken("");
      setPendingUrlVars({});
      setPendingHeaderValues({});
      setPendingEnvValues(initialFieldValues(option.envVars));
    }
  };

  const openRegistryInstallSheet = (entry: McpRegistryServerEntry) => {
    setErrorMessage(null);
    setNoticeMessage(null);
    setPendingRegistryEntry(entry);
    setPendingConnName(entry.title);
    setPendingConnId(suggestRegistryConnectorId(entry));
    applyPendingRegistryOption(entry, 0);
  };

  const installOptionLabel = (option: McpRegistryInstallOption): string => {
    if (option.kind === "http") {
      return option.transportType === "sse" ? gt("Remote SSE") : gt("Remote HTTP");
    }
    switch (option.registryType) {
      case "npm":
        return "npx (npm)";
      case "pypi":
        return "uvx (PyPI)";
      case "oci":
        return gt("Docker (OCI)");
    }
  };

  const trustTierLabel = (tier: McpRegistryTrustTier): string => {
    switch (tier) {
      case "github_curated":
        return gt("GitHub");
      case "domain_verified":
        return gt("Domain verified");
      case "community_namespace":
        return gt("Community");
    }
  };

  const pendingOption =
    pendingRegistryEntry !== null
      ? (pendingRegistryEntry.installOptions[pendingOptionIndex] ??
        pendingRegistryEntry.installOptions[0] ??
        null)
      : null;
  const pendingHttpOption = pendingOption?.kind === "http" ? pendingOption : null;
  const pendingStdioOption = pendingOption?.kind === "stdio" ? pendingOption : null;
  const pendingExpandedUrl = pendingHttpOption
    ? expandUrlTemplate(pendingHttpOption.urlTemplate, pendingUrlVars)
    : { url: "", missingVariables: [] as ReadonlyArray<string> };
  const pendingSplitHeaders = pendingHttpOption
    ? splitFieldValues(pendingHttpOption.headers, pendingHeaderValues)
    : { plain: {}, secrets: {}, missingRequired: [] as ReadonlyArray<string> };
  const pendingSplitEnv = pendingStdioOption
    ? splitFieldValues(pendingStdioOption.envVars, pendingEnvValues)
    : { plain: {}, secrets: {}, missingRequired: [] as ReadonlyArray<string> };
  const pendingMissingBearer =
    pendingHttpOption !== null &&
    pendingAuthMode === "bearer" &&
    pendingHttpOption.bearerRequired === true &&
    stripBearerPrefix(pendingBearerToken).length === 0;
  const canConfirmRegistryInstall =
    pendingRegistryEntry !== null &&
    pendingOption !== null &&
    !savingRegistryEntry &&
    (pendingHttpOption !== null
      ? pendingExpandedUrl.missingVariables.length === 0 &&
        !hasUnresolvedTemplateVariable(pendingExpandedUrl.url) &&
        !pendingMissingBearer &&
        pendingSplitHeaders.missingRequired.length === 0
      : pendingSplitEnv.missingRequired.length === 0);

  const handleConfirmRegistryInstall = async () => {
    if (!canManageConnectors || !pendingRegistryEntry || !pendingOption || savingRegistryEntry) {
      return;
    }
    const resolvedId = slugifyConnectorId(
      pendingConnId || pendingConnName || suggestRegistryConnectorId(pendingRegistryEntry),
      48,
    ) as McpConnectorId;
    if (!resolvedId) {
      setErrorMessage(gt("Enter a connector name or ID."));
      return;
    }

    let transport: McpConnectorUpsertInput["transport"];
    if (pendingOption.kind === "http") {
      const cleanedBearer = stripBearerPrefix(pendingBearerToken);
      const hasSecretHeaders = Object.keys(pendingSplitHeaders.secrets).length > 0;
      transport = {
        kind: "http",
        url: pendingExpandedUrl.url,
        authMode: pendingAuthMode,
        headers: pendingSplitHeaders.plain,
        ...(hasSecretHeaders ? { secretHeaders: pendingSplitHeaders.secrets } : {}),
        ...(pendingAuthMode === "bearer" && cleanedBearer.length > 0
          ? { bearerToken: { kind: "literal", value: cleanedBearer } }
          : {}),
      };
    } else {
      const hasSecretEnv = Object.keys(pendingSplitEnv.secrets).length > 0;
      transport = {
        kind: "stdio",
        command: pendingOption.command,
        args: [...pendingOption.args],
        env: pendingSplitEnv.plain,
        ...(hasSecretEnv ? { secretEnv: pendingSplitEnv.secrets } : {}),
      };
    }

    const docsUrl = primaryRegistryDocsUrl(pendingRegistryEntry);
    setSavingRegistryEntry(true);
    const result = await upsertConnector({
      environmentId,
      input: {
        id: resolvedId,
        name: pendingConnName.trim() || pendingRegistryEntry.title,
        ...(pendingRegistryEntry.description
          ? { description: pendingRegistryEntry.description }
          : {}),
        ...(pendingRegistryEntry.iconUrl ? { iconUrl: pendingRegistryEntry.iconUrl } : {}),
        ...(pendingRegistryEntry.darkIconUrl
          ? { darkIconUrl: pendingRegistryEntry.darkIconUrl }
          : {}),
        ...(docsUrl ? { docsUrl } : {}),
        source: "registry",
        registrySource: pendingRegistryEntry.source,
        registryServerName: pendingRegistryEntry.serverName,
        registryVersion: pendingRegistryEntry.version,
        enabled: true,
        transport,
      },
    });
    setSavingRegistryEntry(false);
    if (result._tag === "Success") {
      setPendingRegistryEntry(null);
      refreshAll();
      if (result.value.status === "auth_required") {
        await handleStartOAuth(result.value);
      } else {
        setNoticeMessage(gt("Added {name}.", { name: result.value.name }));
      }
    } else {
      reportFailure(result.cause);
    }
  };

  const sharedAssistantFilterValue = "__shared_assistants__";
  const [skillScopeFilter, setSkillScopeFilter] = useState<SkillScopeFilter>("all");
  const [skillProviderFilter, setSkillProviderFilter] = useState<string>(
    sharedAssistantFilterValue,
  );
  const stickyModelSelection = useStickyComposerModelSelection();
  const envProviders = serverConfig?.providers ?? [];

  const reconciledSkills = reconcileCustomizeSkills({
    managedSkills,
    managedEnvironmentId: environmentId,
    environments: [
      {
        environmentId,
        environmentLabel,
        providers: envProviders,
      },
    ],
    resolveProviderDisplayName: resolveProviderInstanceDisplayName,
  });

  const skillScopeOptions = (
    [
      { value: "all", label: gt("All"), count: reconciledSkills.scopeCounts.all },
      { value: "anywork", label: gt("AnyWork"), count: reconciledSkills.scopeCounts.anywork },
      { value: "user", label: gt("My skills"), count: reconciledSkills.scopeCounts.user },
    ] as const
  ).filter((option) => option.value === "all" || option.count > 0);
  const effectiveSkillScopeFilter: SkillScopeFilter = skillScopeOptions.some(
    (option) => option.value === skillScopeFilter,
  )
    ? skillScopeFilter
    : "all";
  const skillProviderNames = reconciledSkills.providerDisplayNames;
  const effectiveSkillProviderFilter =
    skillProviderFilter !== sharedAssistantFilterValue &&
    skillProviderNames.includes(skillProviderFilter)
      ? skillProviderFilter
      : null;
  const showSkillAssistantFilter =
    skillProviderNames.length > 0 &&
    (skillProviderNames.length > 1 || reconciledSkills.providerExclusive.length > 0);
  const skillAssistantOptions = [
    { value: sharedAssistantFilterValue, label: gt("Shared") },
    ...skillProviderNames.map((name) => ({ value: name, label: name })),
  ];

  const filteredSkills = filterCustomizeSkills(reconciledSkills, {
    scope: effectiveSkillScopeFilter,
    providerDisplayName: effectiveSkillProviderFilter,
    query: searchQuery,
  });

  const sortedPackages = focusedPackageId
    ? [...packages].sort((left, right) => {
        if (left.id === focusedPackageId) return -1;
        if (right.id === focusedPackageId) return 1;
        return left.name.localeCompare(right.name);
      })
    : packages;

  const refreshAll = () => {
    connectorsQuery.refresh();
    packagesQuery.refresh();
    skillsQuery.refresh();
  };

  const openPackagesSheet = (packageId?: PluginId | null) => {
    setFocusedPackageId(packageId ?? null);
    setPackagesSheetOpen(true);
  };

  const reportFailure = (cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"]) => {
    const err = squashAtomCommandFailure({ cause });
    setErrorMessage(errorDisplayMessage(err));
  };

  const handleToggleConnector = async (connector: McpConnectorView, enabled: boolean) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setBusyId(`conn:${connector.id}`);
    const result = await setConnectorEnabled({
      environmentId,
      input: { id: connector.id, enabled },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
    } else {
      reportFailure(result.cause);
    }
  };

  const handleToggleIsolateProviderMcp = async (enabled: boolean) => {
    if (!canUpdateSettings) return;
    setErrorMessage(null);
    setBusyId("setting:isolate-mcp");
    const result = await updateServerSettings({
      environmentId,
      input: { patch: { isolateProviderMcpServers: enabled } },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setNoticeMessage(
        enabled
          ? gt("Provider-native MCP servers isolated.")
          : gt("Provider-native MCP servers allowed."),
      );
    } else {
      reportFailure(result.cause);
    }
  };

  const handleStartOAuth = async (connector: McpConnectorView) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setBusyId(`oauth:${connector.id}`);
    const result = await startOAuth({
      environmentId,
      input: { id: connector.id },
    });
    setBusyId(null);
    if (result._tag !== "Success") {
      reportFailure(result.cause);
      return;
    }

    const started = result.value;
    if (started.kind === "authorization_code") {
      activeDeviceFlowRef.current = null;
      setOauthDeviceFlow(null);
      setOauthCallbackConnector(connector);
      setOauthCallbackUrl("");
      const opened = await tryOpenExternalUrl(started.authorizationUrl, "provider-auth");
      if (opened) {
        setNoticeMessage(
          gt(
            "Finish signing in to {name} in your browser, then paste the callback URL or tap Refresh.",
            {
              name: connector.name,
            },
          ),
        );
      } else {
        setErrorMessage(gt("Could not open the sign-in link on this device."));
      }
      return;
    }

    const flowToken = { connectorId: connector.id, flowId: started.flowId };
    activeDeviceFlowRef.current = flowToken;
    setOauthCallbackConnector(null);
    setCopiedDeviceCode(false);
    setOauthDeviceFlow({
      connector,
      flowId: started.flowId,
      authorizationUrl: started.authorizationUrl,
      verificationUri: started.verificationUri,
      userCode: started.userCode,
      waiting: true,
    });
    const copied = await Clipboard.setStringAsync(started.userCode)
      .then(() => true)
      .catch(() => false);
    if (copied) {
      setCopiedDeviceCode(true);
    }

    const waited = await waitOAuth({
      environmentId,
      input: { id: connector.id, flowId: started.flowId },
    });
    if (
      activeDeviceFlowRef.current?.connectorId !== flowToken.connectorId ||
      activeDeviceFlowRef.current?.flowId !== flowToken.flowId
    ) {
      return;
    }
    activeDeviceFlowRef.current = null;
    if (waited._tag === "Success") {
      setOauthDeviceFlow((current) => (current?.flowId === started.flowId ? null : current));
      refreshAll();
      if (waited.value.status === "connected") {
        setNoticeMessage(gt("Connected {name}.", { name: waited.value.name }));
      } else {
        setErrorMessage(
          waited.value.errorMessage ??
            gt("Signed in to {name}, but connection failed.", { name: waited.value.name }),
        );
      }
      return;
    }
    if (isAtomCommandInterrupted(waited)) return;
    const failure = squashAtomCommandFailure(waited);
    const message =
      errorDisplayMessage(failure) ??
      (failure instanceof Error ? failure.message : String(failure));
    setOauthDeviceFlow((current) =>
      current?.flowId === started.flowId
        ? { ...current, waiting: false, errorMessage: message }
        : current,
    );
    setErrorMessage(message);
  };

  const handleCancelDeviceOAuth = async () => {
    if (!canManageConnectors || !oauthDeviceFlow) return;
    const { connector, flowId } = oauthDeviceFlow;
    activeDeviceFlowRef.current = null;
    setBusyId(`oauth-cancel:${connector.id}`);
    const result = await cancelOAuth({
      environmentId,
      input: { id: connector.id, flowId },
    });
    setBusyId(null);
    setOauthDeviceFlow(null);
    setCopiedDeviceCode(false);
    if (result._tag === "Failure") {
      reportFailure(result.cause);
    }
  };

  const handleCompleteOAuth = async () => {
    if (!canManageConnectors || !oauthCallbackConnector || !oauthCallbackUrl.trim()) return;
    setErrorMessage(null);
    setBusyId(`oauth-complete:${oauthCallbackConnector.id}`);
    const result = await completeOAuth({
      environmentId,
      input: {
        id: oauthCallbackConnector.id,
        callbackUrl: oauthCallbackUrl.trim(),
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setOauthCallbackConnector(null);
      setOauthCallbackUrl("");
      refreshAll();
      setNoticeMessage(gt("Connected {name}.", { name: result.value.name }));
    } else {
      reportFailure(result.cause);
    }
  };

  const handleOpenLocalImport = async () => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setLocalImportOpen(true);
    setLocalImportOverwrite(false);
    setLocalImportEnabled(true);
    setScanningLocal(true);
    const result = await discoverLocalConnectors({
      environmentId,
      input: { spaceRoots },
    });
    setScanningLocal(false);
    if (result._tag === "Success") {
      setLocalCandidates(result.value.entries);
      setSelectedLocalKeys(
        result.value.entries
          .filter((item) => !item.alreadyConfigured)
          .map((item) => localConnectorSelectionKey(item)),
      );
    } else {
      setLocalCandidates([]);
      setSelectedLocalKeys([]);
      reportFailure(result.cause);
    }
  };

  const toggleLocalSelection = (key: string) => {
    setSelectedLocalKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  };

  const handleImportLocal = async () => {
    if (!canManageConnectors) return;
    const selectedSet = new Set(selectedLocalKeys);
    const items = localCandidates
      .filter((item) => selectedSet.has(localConnectorSelectionKey(item)))
      .map((item) => ({
        source: item.source,
        sourcePath: item.sourcePath,
        name: item.name,
        targetId: item.suggestedId,
      }));
    if (items.length === 0) return;
    setErrorMessage(null);
    setBusyId("import:local");
    const result = await importLocalConnectors({
      environmentId,
      input: {
        items,
        spaceRoots,
        enabled: localImportEnabled,
        overwrite: localImportOverwrite,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setLocalImportOpen(false);
      refreshAll();
      setNoticeMessage(
        result.value.imported.length > 0
          ? gt("Imported {count} MCP connectors.", { count: result.value.imported.length })
          : gt("No new connectors imported."),
      );
    } else {
      reportFailure(result.cause);
    }
  };

  const localSourceLabel = (source: McpLocalConfigSource): string => {
    switch (source) {
      case "codex":
        return gt("Codex");
      case "claude":
        return gt("Claude Code");
      case "claude-project":
        return gt("Project .mcp.json");
    }
  };

  const handleDisconnectOAuth = async (connector: McpConnectorView) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setBusyId(`oauth:${connector.id}`);
    const result = await disconnectOAuth({
      environmentId,
      input: { id: connector.id },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
      setNoticeMessage(gt("Signed out of {name}.", { name: connector.name }));
    } else {
      reportFailure(result.cause);
    }
  };

  const handleAddCatalogConnector = async (entry: McpConnectorCatalogEntry) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setBusyId(`catalog:${entry.id}`);
    const result = await upsertConnector({
      environmentId,
      input: {
        id: entry.id as McpConnectorId,
        name: entry.name,
        description: entry.description,
        catalogId: entry.id,
        source: "catalog",
        ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
        ...(entry.darkIconUrl ? { darkIconUrl: entry.darkIconUrl } : {}),
        ...(entry.docsUrl ? { docsUrl: entry.docsUrl } : {}),
        enabled: true,
        transport: {
          kind: "http",
          url: entry.url,
          authMode: entry.defaultAuthMode,
          headers: {},
          ...(entry.defaultScopes && entry.defaultScopes.length > 0
            ? { oauth: { scopes: [...entry.defaultScopes] } }
            : {}),
        },
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
      if (result.value.status === "auth_required") {
        await handleStartOAuth(result.value);
      } else {
        setNoticeMessage(gt("Added {name}.", { name: result.value.name }));
      }
    } else {
      reportFailure(result.cause);
    }
  };

  const handleDeleteConnector = (connector: McpConnectorView) => {
    if (!canManageConnectors) return;
    Dialog.alert(
      gt("Remove {name}?", { name: connector.name }),
      gt("Stored credentials and OAuth tokens for this connector will be deleted."),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Remove"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(`conn:${connector.id}`);
              const result = await deleteConnector({
                environmentId,
                input: { id: connector.id },
              });
              setBusyId(null);
              if (result._tag === "Success") {
                if (activeDeviceFlowRef.current?.connectorId === connector.id) {
                  activeDeviceFlowRef.current = null;
                }
                setOauthDeviceFlow((current) =>
                  current?.connector.id === connector.id ? null : current,
                );
                refreshAll();
              } else {
                reportFailure(result.cause);
              }
            })();
          },
        },
      ],
    );
  };

  const handleRefreshHub = async () => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setBusyId("refresh:hub");
    const result = await refreshConnectors({ environmentId, input: {} });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
    } else {
      reportFailure(result.cause);
    }
  };

  const handleTogglePackage = async (pkg: PluginPackageView, enabled: boolean) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setBusyId(`pkg:${pkg.id}`);
    const result = await setPackageEnabled({
      environmentId,
      input: { id: pkg.id, enabled },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
    } else {
      reportFailure(result.cause);
    }
  };

  const handleRefreshPackage = async (pkg: PluginPackageView) => {
    if (!canManageConnectors) return;
    setErrorMessage(null);
    setBusyId(`pkg:${pkg.id}`);
    const result = await refreshPackage({
      environmentId,
      input: { id: pkg.id },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
      setNoticeMessage(gt("Updated {name}.", { name: result.value.name }));
    } else {
      reportFailure(result.cause);
    }
  };

  const handleUninstallPackage = (pkg: PluginPackageView) => {
    if (!canManageConnectors) return;
    Dialog.alert(
      gt("Remove {name}?", { name: pkg.name }),
      gt("This removes its bundled skills and connectors."),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Remove"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(`pkg:${pkg.id}`);
              const result = await deletePackage({
                environmentId,
                input: { id: pkg.id },
              });
              setBusyId(null);
              if (result._tag === "Success") {
                refreshAll();
              } else {
                reportFailure(result.cause);
              }
            })();
          },
        },
      ],
    );
  };

  const handleToggleSkill = async (skill: ManagedSkillSummary, enabled: boolean) => {
    if (!canWriteSkills) return;
    setErrorMessage(null);
    setBusyId(`skill:${skill.id}`);
    const result = await setSkillEnabled({
      environmentId,
      input: {
        scope: skill.scope,
        slug: skill.slug,
        ...(skill.origin ? { origin: skill.origin } : {}),
        ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
        ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
        enabled,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      refreshAll();
    } else {
      reportFailure(result.cause);
    }
  };

  const handleDeleteSkill = (skill: ManagedSkillSummary) => {
    const sourceKind = resolveManagedSkillSourceKind(skill);
    if (!canWriteSkills || (sourceKind !== "managed" && sourceKind !== "shared")) return;
    Dialog.alert(
      gt("Delete ${slug}?", { slug: skill.slug }),
      sourceKind === "shared"
        ? gt(
            "This deletes the skill directory from ~/.agents/skills and any linked assistant entry pointing to it.",
          )
        : gt("This deletes the SKILL.md file and its assistant projections."),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Delete"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(`skill:${skill.id}`);
              const result = await deleteSkill({
                environmentId,
                input: {
                  scope: skill.scope,
                  slug: skill.slug,
                  ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
                },
              });
              setBusyId(null);
              if (result._tag === "Success") {
                refreshAll();
              } else {
                reportFailure(result.cause);
              }
            })();
          },
        },
      ],
    );
  };

  const openInstallSkillSheet = () => {
    setInstallSkillSource("");
    setInstallSkillScope("personal");
    setInstallSkillProjectId(envProjects[0] ? String(envProjects[0].id) : "");
    setInstallSkillSheetOpen(true);
  };

  const installSkillTargetProject =
    envProjects.find((project) => String(project.id) === installSkillProjectId) ?? envProjects[0];

  const handleStartInstallSkillChat = () => {
    const targetProject =
      installSkillScope === "space" ? installSkillTargetProject : envProjects[0];
    if (!targetProject) {
      setInstallSkillSheetOpen(false);
      setNoticeMessage(gt("Add a project first to install skills in chat."));
      return;
    }
    const launchSelection = resolveSkillLaunchModelSelection({
      providers: envProviders,
      exclusiveProviderInstanceId: null,
      currentProviderInstanceId: stickyModelSelection?.instanceId ?? null,
      ...(stickyModelSelection
        ? { preferredByProvider: { [stickyModelSelection.instanceId]: stickyModelSelection } }
        : {}),
    });
    const prompt = buildInstallSkillPrompt({
      source: installSkillSource,
      scope: installSkillScope,
      ...(installSkillScope === "space"
        ? {
            spaceRoot: targetProject.workspaceRoot,
            spaceName: targetProject.title,
          }
        : {}),
    });
    const draftKey = createNewTaskDraft({
      environmentId: targetProject.environmentId,
      projectId: targetProject.id,
    });
    if (launchSelection.modelSelection) {
      updateComposerDraftSettings(draftKey, { modelSelection: launchSelection.modelSelection });
    }
    setComposerDraftText(draftKey, prompt);
    setInstallSkillSheetOpen(false);
    setInstallSkillSource("");
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          draftId: draftKey,
          environmentId: String(targetProject.environmentId),
          projectId: String(targetProject.id),
          title: targetProject.title,
        },
      },
    });
  };

  const handleLaunchSkillSlug = (
    slug: string,
    options?: {
      readonly spaceRoot?: string;
      readonly exclusiveProviderInstanceId?: ProviderInstanceId | null;
      readonly exclusiveProviderDisplayName?: string;
      readonly supportedProviderInstanceIds?: ReadonlyArray<ProviderInstanceId>;
    },
  ) => {
    const targetProject =
      (options?.spaceRoot
        ? envProjects.find((project) => project.workspaceRoot === options.spaceRoot)
        : undefined) ?? envProjects[0];
    if (!targetProject) {
      setNoticeMessage(gt("Add a project first to run ${slug} in chat.", { slug }));
      return;
    }
    const launchSelection = resolveSkillLaunchModelSelection({
      providers: envProviders,
      exclusiveProviderInstanceId: options?.exclusiveProviderInstanceId ?? null,
      ...(options?.supportedProviderInstanceIds
        ? { supportedProviderInstanceIds: options.supportedProviderInstanceIds }
        : {}),
      currentProviderInstanceId: stickyModelSelection?.instanceId ?? null,
      ...(stickyModelSelection
        ? { preferredByProvider: { [stickyModelSelection.instanceId]: stickyModelSelection } }
        : {}),
    });
    if (launchSelection.unavailableExclusiveProvider) {
      setErrorMessage(
        gt(
          "{provider} is currently unavailable. Enable and sign in to it before using this skill.",
          {
            provider: options?.exclusiveProviderDisplayName ?? gt("This assistant"),
          },
        ),
      );
      return;
    }
    const draftKey = createNewTaskDraft({
      environmentId: targetProject.environmentId,
      projectId: targetProject.id,
    });
    if (launchSelection.modelSelection) {
      updateComposerDraftSettings(draftKey, { modelSelection: launchSelection.modelSelection });
    }
    setComposerDraftText(draftKey, `$${slug} `);
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId: uuidv4(),
          draftId: draftKey,
          environmentId: String(targetProject.environmentId),
          projectId: String(targetProject.id),
          title: targetProject.title,
        },
      },
    });
  };

  const statusLabel = (status: McpConnectorView["status"]): string => {
    switch (status) {
      case "connected":
        return gt("Connected");
      case "auth_required":
        return gt("Sign in required");
      case "error":
        return gt("Error");
      case "connecting":
        return gt("Connecting");
      case "disconnected":
        return gt("Disconnected");
      case "disabled":
        return gt("Disabled");
    }
  };

  const sourceLabels = {
    app: gt("Exclusive"),
    repo: gt("Project"),
    project: gt("Project"),
    personal: gt("Global"),
    system: gt("Exclusive"),
    other: gt("Local"),
  } as const;

  const loading =
    (section === "connectors" && connectorsQuery.isPending && !connectorsQuery.data) ||
    (section === "skills" &&
      skillsQuery.isPending &&
      !skillsQuery.data &&
      reconciledSkills.userDiscovered.length === 0 &&
      reconciledSkills.providerExclusive.length === 0);

  const hasSkillSearchQuery = trimmedSearchQuery.length > 0;
  const minVisibleSkillGroupSize = hasSkillSearchQuery ? 1 : 2;

  const isSkillGroupExpanded = (groupKey: string, itemCount: number): boolean => {
    if (hasSkillSearchQuery) return true;
    const override = skillGroupExpandedOverrides[groupKey];
    if (override !== undefined) return override;
    return itemCount <= SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD;
  };

  const toggleSkillGroupExpanded = (groupKey: string, itemCount: number): void => {
    setSkillGroupExpandedOverrides((prev) => {
      const current = prev[groupKey] ?? itemCount <= SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD;
      return { ...prev, [groupKey]: !current };
    });
  };

  const renderSkillGroupHeader = (
    groupKey: string,
    name: string,
    itemCount: number,
    showTopBorder: boolean,
  ) => {
    const expanded = isSkillGroupExpanded(groupKey, itemCount);
    return (
      <Pressable
        key={`${groupKey}:header`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => toggleSkillGroupExpanded(groupKey, itemCount)}
        className={cn(
          "flex-row items-center justify-between gap-2 bg-subtle px-4 py-2.5 active:opacity-75",
          showTopBorder && "border-t border-border-subtle",
        )}
      >
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView
            name={expanded ? "chevron.down" : "chevron.right"}
            size={12}
            tintColorClassName="accent-icon-subtle"
          />
          <Text
            textRole="footnote"
            className="flex-1 font-t3-medium text-foreground"
            numberOfLines={1}
          >
            {name}
          </Text>
        </View>
        <Text textRole="caption" className="text-foreground-muted">
          {String(itemCount)}
        </Text>
      </Pressable>
    );
  };

  const exclusiveSkillSections = filteredSkills.providerExclusiveGroups.map((group) => {
    const groupLaunch = resolveSkillLaunchModelSelection({
      providers: envProviders,
      exclusiveProviderInstanceId: group.provider.providerInstanceId,
    });
    const groupedExclusive = applySkillGroups(
      group.skills,
      (entry) =>
        formatExclusiveSkillGroupKey(group.provider.providerInstanceId, entry.normalizedName),
      skillGroups,
      { minGroupSize: minVisibleSkillGroupSize },
    );
    const renderExclusiveRow = (entry: (typeof group.skills)[number], showBorder: boolean) => {
      const description =
        entry.skill.shortDescription?.trim() || entry.skill.description?.trim() || "";
      return (
        <View
          key={entry.id}
          className={cn("bg-grouped-card", showBorder && "border-t border-border-subtle")}
        >
          <View className="flex-row items-start gap-3 px-4 py-3.5">
            <SkillTileIcon skill={entry.skill} environmentId={environmentId} />
            <View className="min-w-0 flex-1 gap-1">
              <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
                {humanizeSkillDisplayName(entry.skill)}
              </Text>
              <Text className="font-mono text-2xs text-foreground-muted" numberOfLines={1}>
                ${entry.skill.name}
              </Text>
              {description ? (
                <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
                  {description}
                </Text>
              ) : null}
              <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                <View className="rounded-md bg-subtle px-1.5 py-0.5">
                  <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                    {gt("{provider} only", {
                      provider: group.provider.providerDisplayName,
                    })}
                  </Text>
                </View>
              </View>
            </View>
            {groupLaunch.unavailableExclusiveProvider ? (
              <Chip label={gt("Unavailable")} />
            ) : (
              <Chip
                label={gt("Use in {provider}", {
                  provider: group.provider.providerDisplayName,
                })}
                icon="square.and.pencil"
                onPress={() =>
                  handleLaunchSkillSlug(entry.skill.name, {
                    exclusiveProviderInstanceId: group.provider.providerInstanceId,
                    exclusiveProviderDisplayName: group.provider.providerDisplayName,
                  })
                }
              />
            )}
          </View>
        </View>
      );
    };
    return (
      <ListSection
        key={group.key}
        title={gt("{provider} · Exclusive ({count})", {
          provider: group.provider.providerDisplayName,
          count: group.skills.length,
        })}
      >
        {groupedExclusive.groups.length === 0 ? (
          group.skills.map((entry, index) => renderExclusiveRow(entry, index > 0))
        ) : (
          <>
            {groupedExclusive.ungrouped.map((entry, index) => renderExclusiveRow(entry, index > 0))}
            {groupedExclusive.groups.map((subgroup, groupIndex) => {
              const toggleKey = `exclusive:${group.key}:${subgroup.name}`;
              const expanded = isSkillGroupExpanded(toggleKey, subgroup.items.length);
              const showHeaderBorder = groupedExclusive.ungrouped.length > 0 || groupIndex > 0;
              return (
                <View key={toggleKey}>
                  {renderSkillGroupHeader(
                    toggleKey,
                    subgroup.name,
                    subgroup.items.length,
                    showHeaderBorder,
                  )}
                  {expanded ? subgroup.items.map((entry) => renderExclusiveRow(entry, true)) : null}
                </View>
              );
            })}
          </>
        )}
      </ListSection>
    );
  });

  const groupedMySkills = applySkillGroups(
    [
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
    ],
    (item) => item.groupKey,
    skillGroups,
    { minGroupSize: minVisibleSkillGroupSize },
  );

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-4 px-4 pt-3"
      contentContainerStyle={{ paddingBottom: Math.max(bottomInset, 18) + 24 }}
    >
      {header}
      {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
      {noticeMessage ? <Notice tone="default" message={noticeMessage} /> : null}

      {packages.length > 0 ? (
        <ListSection>
          <ListRow
            icon="cube"
            label={gt("Imported packages ({count})", { count: packages.length })}
            onPress={() => openPackagesSheet(null)}
          />
        </ListSection>
      ) : null}

      {loading ? (
        <View className="items-center py-12">
          <AppActivityIndicator />
        </View>
      ) : null}

      {section === "connectors" && !loading ? (
        <View className="gap-5">
          <ListSection>
            <ListToggleRow
              icon="cable.connector"
              label={gt("Use AnyWork MCP Hub exclusively")}
              description={gt(
                "Disable local Codex, Claude Code, Cursor, and fx MCP configs (plus hosted Codex/Claude connectors) so sessions only use connectors enabled here.",
              )}
              value={isolateProviderMcpServers}
              disabled={!canUpdateSettings || busyId === "setting:isolate-mcp"}
              onValueChange={(next) => void handleToggleIsolateProviderMcp(next)}
            />
          </ListSection>

          {filteredConnectors.length === 0 ? (
            <View className="gap-2">
              <View className="flex-row items-center justify-between gap-2 px-2">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {gt("Connected MCP Hub ({count})", { count: filteredConnectors.length })}
                </Text>
                {canManageConnectors ? (
                  <View className="flex-row items-center gap-1.5">
                    <Chip
                      label={gt("Import CLI")}
                      icon="tray.and.arrow.down"
                      onPress={() => void handleOpenLocalImport()}
                    />
                    <Chip
                      label={gt("Reconnect")}
                      icon="arrow.clockwise"
                      disabled={busyId === "refresh:hub"}
                      onPress={() => void handleRefreshHub()}
                    />
                  </View>
                ) : null}
              </View>
              <EmptyState
                variant="plain"
                title={gt("No connectors configured")}
                detail={gt(
                  "Add an official remote MCP connector below or configure a custom HTTP/stdio server on desktop or web.",
                )}
              />
            </View>
          ) : (
            <ListSection
              title={gt("Connected MCP Hub ({count})", { count: filteredConnectors.length })}
              trailing={
                canManageConnectors ? (
                  <View className="flex-row items-center gap-1.5">
                    <Chip
                      label={gt("Import CLI")}
                      icon="tray.and.arrow.down"
                      onPress={() => void handleOpenLocalImport()}
                    />
                    <Chip
                      label={gt("Reconnect")}
                      icon="arrow.clockwise"
                      disabled={busyId === "refresh:hub"}
                      onPress={() => void handleRefreshHub()}
                    />
                  </View>
                ) : undefined
              }
            >
              {filteredConnectors.map((connector, index) => {
                const isBusy =
                  busyId === `conn:${connector.id}` || busyId === `oauth:${connector.id}`;
                const isHttp = connector.transport.kind === "http";
                return (
                  <View
                    key={connector.id}
                    className={cn("bg-grouped-card", index > 0 && "border-t border-border-subtle")}
                  >
                    <View className="flex-row items-start gap-3 px-4 py-3.5">
                      <ConnectorTileIcon
                        iconUrl={connector.iconUrl}
                        darkIconUrl={connector.darkIconUrl}
                        transportKind={isHttp ? "http" : "stdio"}
                      />
                      <View className="min-w-0 flex-1 gap-1">
                        <View className="flex-row items-center gap-2">
                          <View
                            className={cn(
                              "size-2 rounded-full",
                              connectorStatusTone(connector.status),
                            )}
                          />
                          <Text
                            textRole="body"
                            className="flex-1 font-t3-medium text-foreground"
                            numberOfLines={1}
                          >
                            {connector.name}
                          </Text>
                        </View>
                        <Text
                          textRole="footnote"
                          className="text-foreground-muted"
                          numberOfLines={2}
                        >
                          {connector.description ??
                            (connector.transport.kind === "http"
                              ? connector.transport.url
                              : connector.transport.command)}
                        </Text>
                        <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text
                              textRole="caption"
                              className="font-t3-medium text-foreground-muted"
                            >
                              {statusLabel(connector.status)}
                            </Text>
                          </View>
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text
                              textRole="caption"
                              className="font-t3-medium text-foreground-muted"
                            >
                              {gt("{count} tools", { count: connector.toolCount })}
                            </Text>
                          </View>
                          {connector.uiAppCount > 0 ? (
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text textRole="caption" className="font-t3-medium text-primary-text">
                                {gt("{count} UI apps", { count: connector.uiAppCount })}
                              </Text>
                            </View>
                          ) : null}
                          {connector.pluginId ? (
                            <Pressable
                              accessibilityRole="button"
                              hitSlop={6}
                              onPress={() => openPackagesSheet(connector.pluginId)}
                              className="rounded-md bg-subtle px-1.5 py-0.5 active:opacity-70"
                            >
                              <Text textRole="caption" className="font-t3-medium text-primary-text">
                                {connector.pluginId}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                        {connector.errorMessage ? (
                          <Text
                            textRole="footnote"
                            className="pt-0.5 text-danger-foreground"
                            numberOfLines={2}
                          >
                            {connector.errorMessage}
                          </Text>
                        ) : null}
                      </View>
                      <ThemedSwitch
                        accessibilityLabel={connector.name}
                        value={connector.enabled}
                        disabled={!canManageConnectors || isBusy}
                        onValueChange={(next) => void handleToggleConnector(connector, next)}
                      />
                    </View>

                    {canManageConnectors ? (
                      <View className="flex-row flex-wrap items-center justify-end gap-2 px-4 pb-3">
                        {connector.transport.kind === "http" &&
                        connector.transport.authMode === "oauth" ? (
                          <>
                            {!connector.oauthState?.connected ||
                            connector.status === "auth_required" ||
                            connector.status === "error" ? (
                              <Button
                                size="compact"
                                tone="secondary"
                                disabled={isBusy}
                                label={
                                  connector.oauthState?.connected || connector.oauthState?.expired
                                    ? gt("Reconnect")
                                    : gt("Sign in")
                                }
                                onPress={() => void handleStartOAuth(connector)}
                              />
                            ) : null}
                            {connector.oauthState?.connected ? (
                              <Button
                                size="compact"
                                tone="secondary"
                                disabled={isBusy}
                                label={gt("Sign out")}
                                onPress={() => void handleDisconnectOAuth(connector)}
                              />
                            ) : null}
                          </>
                        ) : null}
                        <Button
                          size="compact"
                          tone="danger"
                          disabled={isBusy}
                          label={gt("Remove")}
                          onPress={() => handleDeleteConnector(connector)}
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </ListSection>
          )}

          <View className="gap-3">
            <View className="flex-row items-center justify-between gap-2 px-1">
              <Text textRole="headline" className="font-t3-medium text-foreground">
                {gt("MCP Marketplace")}
              </Text>
              <Chip
                label={gt("Refresh")}
                icon="arrow.clockwise"
                disabled={
                  registryLoading ||
                  (marketplaceSource === "official" &&
                    searchCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS)
                }
                onPress={() => void handleRefreshMarketplace()}
              />
            </View>

            <SegmentedControl
              size="compact"
              options={[
                { value: "github" as const, label: gt("Featured") },
                { value: "official" as const, label: gt("Community") },
              ]}
              selected={marketplaceSource}
              onSelect={handleSelectMarketplaceSource}
            />

            <SegmentedControl
              size="compact"
              options={[
                { value: "all" as const, label: gt("All") },
                { value: "remote" as const, label: gt("Remote") },
                { value: "local" as const, label: gt("Local") },
              ]}
              selected={transportFilter}
              onSelect={handleSelectTransportFilter}
            />

            {marketplaceSource === "github" && registryStale && registryWarning ? (
              <Notice
                message={
                  registryWarning === "rate_limited"
                    ? gt(
                        "GitHub MCP Registry rate limit reached. Showing cached results and built-in official connectors.",
                      )
                    : gt(
                        "GitHub MCP Registry is temporarily unreachable. Showing cached results and built-in official connectors.",
                      )
                }
              />
            ) : null}

            {marketplaceSource === "github" && registryError ? (
              <Notice
                message={gt(
                  "Could not load online GitHub MCP Registry. Built-in official remote connectors remain available offline.",
                )}
              />
            ) : null}

            {marketplaceSource === "github" && visibleBuiltinCatalog.length > 0 ? (
              <ListSection
                title={gt("Built-in official ({count})", { count: filteredCatalog.length })}
                trailing={
                  query.length === 0 &&
                  !registryError &&
                  filteredCatalog.length > MOBILE_COLLAPSED_BUILTIN_COUNT ? (
                    <Chip
                      label={
                        showAllBuiltin
                          ? gt("Show fewer")
                          : gt("Show all {count}", { count: filteredCatalog.length })
                      }
                      onPress={() => setShowAllBuiltin((current) => !current)}
                    />
                  ) : undefined
                }
              >
                {visibleBuiltinCatalog.map((entry, index) => {
                  const installed = matchInstalledCatalogConnector(entry, connectors) !== undefined;
                  const isBusy = busyId === `catalog:${entry.id}`;
                  return (
                    <View
                      key={entry.id}
                      className={cn(
                        "flex-row items-center gap-3 bg-grouped-card px-4 py-3",
                        index > 0 && "border-t border-border-subtle",
                      )}
                    >
                      <ConnectorTileIcon
                        iconUrl={entry.iconUrl}
                        darkIconUrl={entry.darkIconUrl}
                        transportKind="http"
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="body"
                          className="font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {entry.name}
                        </Text>
                        <Text
                          textRole="footnote"
                          className="text-foreground-muted"
                          numberOfLines={2}
                        >
                          {entry.description}
                        </Text>
                      </View>
                      {installed ? (
                        <Chip label={gt("Added")} />
                      ) : (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt("Add")}
                          loading={isBusy}
                          disabled={!canManageConnectors || isBusy}
                          onPress={() => void handleAddCatalogConnector(entry)}
                        />
                      )}
                    </View>
                  );
                })}
              </ListSection>
            ) : null}

            {officialAwaitingQuery ? (
              <View className="gap-3">
                <EmptyState
                  variant="plain"
                  title={gt("Search the Official MCP Registry")}
                  detail={gt(
                    "Type at least 3 characters in the search bar above to query community MCP servers (latest versions only).",
                  )}
                />
                <View className="flex-row flex-wrap justify-center gap-2">
                  {MOBILE_COMMUNITY_SUGGESTIONS.map((term) => (
                    <Chip
                      key={term}
                      label={term}
                      onPress={() => onNavigateToItem("connectors", term)}
                    />
                  ))}
                </View>
              </View>
            ) : officialNeedsMoreChars ? (
              <EmptyState
                variant="plain"
                title={gt("Keep typing to search")}
                detail={gt("Enter at least 3 characters to search the Official MCP Registry.")}
              />
            ) : marketplaceSource === "official" && registryError ? (
              <ErrorBanner message={gt("Could not query the Official MCP Registry.")} />
            ) : marketplaceSource === "github" && registryError ? null : (
              <ListSection
                title={
                  marketplaceSource === "github"
                    ? registryTotalCount !== undefined
                      ? gt("GitHub MCP Registry ({count})", { count: registryTotalCount })
                      : gt("GitHub MCP Registry")
                    : gt("Official MCP Registry results")
                }
                trailing={registryLoading ? <AppActivityIndicator size="small" /> : undefined}
              >
                {dedupedRegistryEntries.length > 0 ? (
                  <>
                    {dedupedRegistryEntries.map((entry, index) => {
                      const installed =
                        matchInstalledRegistryConnector(entry, connectors) !== undefined;
                      const primaryKind = entry.hasRemote ? "http" : "stdio";
                      const transportLabel =
                        entry.hasRemote && entry.hasLocal
                          ? gt("Remote · Local")
                          : entry.hasRemote
                            ? gt("Remote")
                            : gt("Local");
                      return (
                        <View
                          key={`${entry.source}:${entry.serverName}`}
                          className={cn(
                            "flex-row items-center gap-3 bg-grouped-card px-4 py-3",
                            index > 0 && "border-t border-border-subtle",
                          )}
                        >
                          <ConnectorTileIcon
                            iconUrl={entry.iconUrl}
                            darkIconUrl={entry.darkIconUrl}
                            transportKind={primaryKind}
                          />
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row items-center gap-1.5">
                              <Text
                                textRole="body"
                                className="flex-1 font-t3-medium text-foreground"
                                numberOfLines={1}
                              >
                                {entry.title}
                              </Text>
                              {entry.stargazerCount !== undefined && entry.stargazerCount > 0 ? (
                                <Text textRole="caption" className="text-foreground-muted">
                                  {gt("{count} stars", {
                                    count: formatCompactStarCount(entry.stargazerCount),
                                  })}
                                </Text>
                              ) : null}
                            </View>
                            <Text
                              textRole="footnote"
                              className="text-foreground-muted"
                              numberOfLines={2}
                            >
                              {entry.description || entry.serverName}
                            </Text>
                            <Text
                              textRole="caption"
                              className="font-mono text-2xs text-foreground-muted"
                              numberOfLines={1}
                            >
                              {`${trustTierLabel(entry.trustTier)} · ${transportLabel} · ${entry.serverName}`}
                            </Text>
                          </View>
                          {installed ? (
                            <Chip label={gt("Added")} />
                          ) : (
                            <Button
                              size="compact"
                              tone="secondary"
                              label={gt("Add")}
                              disabled={!canManageConnectors}
                              onPress={() => openRegistryInstallSheet(entry)}
                            />
                          )}
                        </View>
                      );
                    })}
                    {registryNextCursor ? (
                      <View className="border-t border-border-subtle bg-grouped-card px-4 py-3">
                        <Button
                          size="compact"
                          tone="secondary"
                          loading={registryLoadingMore}
                          disabled={registryLoadingMore || registryLoading}
                          label={
                            registryTotalCount !== undefined
                              ? gt("Load more ({shown} / {total})", {
                                  shown: registryEntries.length,
                                  total: registryTotalCount,
                                })
                              : gt("Load more")
                          }
                          onPress={() => void handleLoadMoreRegistry()}
                        />
                      </View>
                    ) : null}
                  </>
                ) : registryHasFetched && !registryLoading && visibleBuiltinCatalog.length === 0 ? (
                  <View className="gap-3 bg-grouped-card px-4 py-5">
                    <EmptyState
                      variant="plain"
                      title={gt("No matching MCP servers")}
                      detail={
                        marketplaceSource === "github"
                          ? gt(
                              "Try searching the Official MCP Registry for more community servers.",
                            )
                          : gt("No community servers matched your keyword and transport filter.")
                      }
                    />
                    {marketplaceSource === "github" &&
                    searchCharCount >= OFFICIAL_REGISTRY_MIN_QUERY_CHARS ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        label={gt('Search "{query}" in Community Registry', {
                          query: trimmedSearchQuery,
                        })}
                        onPress={() => handleSelectMarketplaceSource("official")}
                      />
                    ) : null}
                  </View>
                ) : null}
              </ListSection>
            )}
          </View>
        </View>
      ) : null}

      {section === "skills" && !loading ? (
        reconciledSkills.scopeCounts.all === 0 ? (
          <View className="items-center gap-3">
            <EmptyState
              variant="plain"
              title={gt("No skills discovered yet")}
              detail={gt(
                "Install a skill with an agent in chat, or create SKILL.md workflows on desktop or web to sync them across all assistants.",
              )}
            />
            <Button
              size="compact"
              tone="secondary"
              label={gt("Install with agent")}
              onPress={openInstallSkillSheet}
            />
          </View>
        ) : (
          <View className="gap-5">
            <View className="flex-row items-center justify-end">
              <Chip
                label={gt("Install with agent")}
                icon="square.and.pencil"
                onPress={openInstallSkillSheet}
              />
            </View>
            {skillScopeOptions.length > 1 ? (
              <SegmentedControl
                size="compact"
                options={skillScopeOptions.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                selected={effectiveSkillScopeFilter}
                onSelect={(next) => setSkillScopeFilter(next)}
              />
            ) : null}

            {showSkillAssistantFilter ? (
              skillAssistantOptions.length <= 4 ? (
                <SegmentedControl
                  size="compact"
                  options={skillAssistantOptions}
                  selected={effectiveSkillProviderFilter ?? sharedAssistantFilterValue}
                  onSelect={(next) => setSkillProviderFilter(next)}
                />
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerClassName="flex-row gap-2"
                >
                  {skillAssistantOptions.map((option) => (
                    <Chip
                      key={option.value}
                      size="small"
                      label={option.label}
                      selected={
                        (effectiveSkillProviderFilter ?? sharedAssistantFilterValue) ===
                        option.value
                      }
                      onPress={() => setSkillProviderFilter(option.value)}
                    />
                  ))}
                </ScrollView>
              )
            ) : null}

            {filteredSkills.totalCount === 0 ? (
              <EmptyState
                variant="plain"
                title={gt("No matching skills")}
                detail={gt("Try another search term to find skills in this environment.")}
              />
            ) : (
              <>
                {effectiveSkillProviderFilter !== null ? exclusiveSkillSections : null}
                {filteredSkills.anywork.length > 0 ? (
                  <ListSection
                    title={gt("Provided by AnyWork ({count})", {
                      count: filteredSkills.anywork.length,
                    })}
                  >
                    {filteredSkills.anywork.map((entry, index) => {
                      const skill = entry.skill;
                      const isBusy = busyId === `skill:${skill.id}`;
                      return (
                        <View
                          key={skill.id}
                          className={cn(
                            "bg-grouped-card",
                            index > 0 && "border-t border-border-subtle",
                          )}
                        >
                          <View className="flex-row items-start gap-3 px-4 py-3.5">
                            <SkillTileIcon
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
                              environmentId={environmentId}
                            />
                            <View className="min-w-0 flex-1 gap-1">
                              <Text
                                textRole="body"
                                className="font-t3-medium text-foreground"
                                numberOfLines={1}
                              >
                                {skill.displayName}
                              </Text>
                              <Text
                                className="font-mono text-2xs text-foreground-muted"
                                numberOfLines={1}
                              >
                                ${skill.slug}
                              </Text>
                              {skill.description ? (
                                <Text
                                  textRole="footnote"
                                  className="text-foreground-muted"
                                  numberOfLines={2}
                                >
                                  {skill.description}
                                </Text>
                              ) : null}
                            </View>
                            <ThemedSwitch
                              accessibilityLabel={skill.displayName}
                              value={skill.enabled}
                              disabled={!canWriteSkills || isBusy}
                              onValueChange={(next) => void handleToggleSkill(skill, next)}
                            />
                          </View>
                          <View className="flex-row flex-wrap items-center justify-end gap-2 px-4 pb-3">
                            <Chip
                              label={gt("New chat")}
                              icon="square.and.pencil"
                              onPress={() =>
                                handleLaunchSkillSlug(skill.slug, {
                                  supportedProviderInstanceIds: entry.syncedProviders.map(
                                    (provider) => provider.providerInstanceId,
                                  ),
                                })
                              }
                            />
                          </View>
                        </View>
                      );
                    })}
                  </ListSection>
                ) : null}

                {filteredSkills.userManaged.length > 0 ||
                filteredSkills.userDiscovered.length > 0 ? (
                  <ListSection
                    title={gt("My skills ({count})", {
                      count:
                        filteredSkills.userManaged.length + filteredSkills.userDiscovered.length,
                    })}
                  >
                    {(() => {
                      const renderManagedRow = (
                        entry: (typeof filteredSkills.userManaged)[number],
                        showBorder: boolean,
                      ) => {
                        const skill = entry.skill;
                        const isBusy = busyId === `skill:${skill.id}`;
                        return (
                          <View
                            key={skill.id}
                            className={cn(
                              "bg-grouped-card",
                              showBorder && "border-t border-border-subtle",
                            )}
                          >
                            <View className="flex-row items-start gap-3 px-4 py-3.5">
                              <SkillTileIcon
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
                                environmentId={environmentId}
                              />
                              <View className="min-w-0 flex-1 gap-1">
                                <Text
                                  textRole="body"
                                  className="font-t3-medium text-foreground"
                                  numberOfLines={1}
                                >
                                  {skill.displayName}
                                </Text>
                                <Text
                                  className="font-mono text-2xs text-foreground-muted"
                                  numberOfLines={1}
                                >
                                  ${skill.slug}
                                </Text>
                                {skill.description ? (
                                  <Text
                                    textRole="footnote"
                                    className="text-foreground-muted"
                                    numberOfLines={2}
                                  >
                                    {skill.description}
                                  </Text>
                                ) : null}
                                <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                                  <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                    <Text
                                      textRole="caption"
                                      className="font-t3-medium text-foreground-muted"
                                    >
                                      {skill.scope === "personal" ? gt("Global") : gt("Project")}
                                    </Text>
                                  </View>
                                  {skill.pluginId ? (
                                    <Pressable
                                      accessibilityRole="button"
                                      hitSlop={6}
                                      onPress={() => openPackagesSheet(skill.pluginId)}
                                      className="rounded-md bg-subtle px-1.5 py-0.5 active:opacity-70"
                                    >
                                      <Text
                                        textRole="caption"
                                        className="font-t3-medium text-primary-text"
                                      >
                                        {skill.pluginId}
                                      </Text>
                                    </Pressable>
                                  ) : null}
                                  {(skill.assetCount ?? 0) > 0 ? (
                                    <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                      <Text
                                        textRole="caption"
                                        className="font-t3-medium text-foreground-muted"
                                      >
                                        {gt(
                                          "{count, plural, one {{count} file} other {{count} files}}",
                                          {
                                            count: skill.assetCount ?? 0,
                                          },
                                        )}
                                      </Text>
                                    </View>
                                  ) : null}
                                </View>
                              </View>
                              <ThemedSwitch
                                accessibilityLabel={skill.displayName}
                                value={skill.enabled}
                                disabled={!canWriteSkills || isBusy}
                                onValueChange={(next) => void handleToggleSkill(skill, next)}
                              />
                            </View>

                            <View className="flex-row flex-wrap items-center justify-end gap-2 px-4 pb-3">
                              <Chip
                                label={gt("New chat")}
                                icon="square.and.pencil"
                                onPress={() =>
                                  handleLaunchSkillSlug(skill.slug, {
                                    ...(skill.spaceRoot ? { spaceRoot: skill.spaceRoot } : {}),
                                    supportedProviderInstanceIds: entry.syncedProviders.map(
                                      (provider) => provider.providerInstanceId,
                                    ),
                                  })
                                }
                              />
                              {canWriteSkills && !skill.pluginId ? (
                                <Button
                                  size="compact"
                                  tone="danger"
                                  disabled={isBusy}
                                  label={gt("Delete")}
                                  onPress={() => handleDeleteSkill(skill)}
                                />
                              ) : null}
                            </View>
                          </View>
                        );
                      };

                      const renderDiscoveredRow = (
                        entry: (typeof filteredSkills.userDiscovered)[number],
                        showBorder: boolean,
                      ) => {
                        const description =
                          entry.skill.shortDescription?.trim() ||
                          entry.skill.description?.trim() ||
                          "";
                        return (
                          <View
                            key={entry.id}
                            className={cn(
                              "bg-grouped-card",
                              showBorder && "border-t border-border-subtle",
                            )}
                          >
                            <View className="flex-row items-start gap-3 px-4 py-3.5">
                              <SkillTileIcon skill={entry.skill} environmentId={environmentId} />
                              <View className="min-w-0 flex-1 gap-1">
                                <Text
                                  textRole="body"
                                  className="font-t3-medium text-foreground"
                                  numberOfLines={1}
                                >
                                  {humanizeSkillDisplayName(entry.skill)}
                                </Text>
                                <Text
                                  className="font-mono text-2xs text-foreground-muted"
                                  numberOfLines={1}
                                >
                                  ${entry.skill.name}
                                </Text>
                                {description ? (
                                  <Text
                                    textRole="footnote"
                                    className="text-foreground-muted"
                                    numberOfLines={2}
                                  >
                                    {description}
                                  </Text>
                                ) : null}
                                <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                                  <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                    <Text
                                      textRole="caption"
                                      className="font-t3-medium text-foreground-muted"
                                    >
                                      {sourceLabels[entry.sourceKind]}
                                    </Text>
                                  </View>
                                </View>
                              </View>
                              <Chip
                                label={gt("New chat")}
                                icon="square.and.pencil"
                                onPress={() =>
                                  handleLaunchSkillSlug(entry.skill.name, {
                                    supportedProviderInstanceIds: entry.providers.map(
                                      (provider) => provider.providerInstanceId,
                                    ),
                                  })
                                }
                              />
                            </View>
                          </View>
                        );
                      };

                      if (groupedMySkills.groups.length === 0) {
                        return (
                          <>
                            {filteredSkills.userManaged.map((entry, index) =>
                              renderManagedRow(entry, index > 0),
                            )}
                            {filteredSkills.userDiscovered.map((entry, index) =>
                              renderDiscoveredRow(
                                entry,
                                filteredSkills.userManaged.length > 0 || index > 0,
                              ),
                            )}
                          </>
                        );
                      }

                      return (
                        <>
                          {groupedMySkills.ungrouped.map((item, index) =>
                            item.kind === "managed"
                              ? renderManagedRow(item.entry, index > 0)
                              : renderDiscoveredRow(item.entry, index > 0),
                          )}
                          {groupedMySkills.groups.map((subgroup, groupIndex) => {
                            const toggleKey = `shared:${subgroup.name}`;
                            const expanded = isSkillGroupExpanded(toggleKey, subgroup.items.length);
                            const showHeaderBorder =
                              groupedMySkills.ungrouped.length > 0 || groupIndex > 0;
                            return (
                              <View key={toggleKey}>
                                {renderSkillGroupHeader(
                                  toggleKey,
                                  subgroup.name,
                                  subgroup.items.length,
                                  showHeaderBorder,
                                )}
                                {expanded
                                  ? subgroup.items.map((item) =>
                                      item.kind === "managed"
                                        ? renderManagedRow(item.entry, true)
                                        : renderDiscoveredRow(item.entry, true),
                                    )
                                  : null}
                              </View>
                            );
                          })}
                        </>
                      );
                    })()}
                  </ListSection>
                ) : null}

                {effectiveSkillProviderFilter === null ? exclusiveSkillSections : null}
              </>
            )}
          </View>
        )
      ) : null}

      {installSkillSheetOpen ? (
        <Sheet
          title={gt("Install skill with agent")}
          onClose={() => setInstallSkillSheetOpen(false)}
        >
          <FitSheet
            header={null}
            avoidsKeyboard
            footer={
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Button
                    tone="secondary"
                    label={gt("Cancel")}
                    onPress={() => setInstallSkillSheetOpen(false)}
                  />
                </View>
                <View className="flex-1">
                  <Button
                    tone="primary"
                    label={gt("Start install chat")}
                    onPress={handleStartInstallSkillChat}
                  />
                </View>
              </View>
            }
          >
            <View className="gap-4">
              <Text textRole="footnote" className="text-foreground-muted">
                {gt(
                  "Start a guided chat using ${slug}. The agent inspects the source, installs into ~/.agents/skills (synced across assistants), checks dependencies, and verifies the setup.",
                  { slug: INSTALL_SKILL_SLUG },
                )}
              </Text>
              <View className="gap-1.5">
                <Text textRole="footnote" className="font-t3-medium text-foreground">
                  {gt("Repository URL or skill name")}
                </Text>
                <AppTextInput
                  value={installSkillSource}
                  onChangeText={setInstallSkillSource}
                  placeholder={gt("https://github.com/org/my-skill")}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="done"
                  onSubmitEditing={handleStartInstallSkillChat}
                  className="rounded-xl border border-border-subtle bg-grouped-card px-3 py-2.5 text-sm text-foreground"
                />
              </View>
              {envProjects.length > 0 ? (
                <View className="gap-2">
                  <Text textRole="footnote" className="font-t3-medium text-foreground">
                    {gt("Scope")}
                  </Text>
                  <SegmentedControl
                    size="compact"
                    options={[
                      { value: "personal", label: gt("Global") },
                      { value: "space", label: gt("Project") },
                    ]}
                    selected={installSkillScope}
                    onSelect={(next) => {
                      if (next === "personal" || next === "space") {
                        setInstallSkillScope(next);
                      }
                    }}
                  />
                </View>
              ) : null}
              {installSkillScope === "space" && envProjects.length > 1 ? (
                <ListSection title={gt("Project")}>
                  {envProjects.map((project, index) => {
                    const selected =
                      installSkillTargetProject !== undefined &&
                      project.id === installSkillTargetProject.id;
                    return (
                      <RowPressable
                        key={String(project.id)}
                        onPress={() => setInstallSkillProjectId(String(project.id))}
                        className={cn(
                          "flex-row items-center justify-between gap-3 bg-grouped-card px-4 py-3",
                          index > 0 && "border-t border-border-subtle",
                        )}
                      >
                        <Text textRole="body" className="flex-1 text-foreground" numberOfLines={1}>
                          {project.title}
                        </Text>
                        {selected ? (
                          <SymbolView
                            name="checkmark"
                            size={14}
                            tintColorClassName="accent-primary-text"
                          />
                        ) : null}
                      </RowPressable>
                    );
                  })}
                </ListSection>
              ) : null}
            </View>
          </FitSheet>
        </Sheet>
      ) : null}

      {packagesSheetOpen ? (
        <Sheet
          title={gt("Imported packages")}
          onClose={() => {
            setPackagesSheetOpen(false);
            setFocusedPackageId(null);
          }}
        >
          <FitSheet header={null}>
            {sortedPackages.length === 0 ? (
              <EmptyState
                variant="plain"
                title={gt("No packages imported")}
                detail={gt(
                  "Import Git repositories or JSON bundles with skills and MCP connectors from desktop or web.",
                )}
              />
            ) : (
              <ListSection>
                {sortedPackages.map((pkg, index) => {
                  const isBusy = busyId === `pkg:${pkg.id}`;
                  const isFocused = focusedPackageId === pkg.id;
                  return (
                    <View
                      key={pkg.id}
                      className={cn(
                        "bg-grouped-card",
                        index > 0 && "border-t border-border-subtle",
                        isFocused && "bg-subtle",
                      )}
                    >
                      <View className="flex-row items-start gap-3 px-4 py-3.5">
                        <View className="size-9 items-center justify-center rounded-xl bg-subtle">
                          <SymbolView
                            name="cube"
                            size={18}
                            tintColorClassName="accent-icon"
                            type="monochrome"
                          />
                        </View>
                        <View className="min-w-0 flex-1 gap-1">
                          <Text
                            textRole="body"
                            className="font-t3-medium text-foreground"
                            numberOfLines={1}
                          >
                            {pkg.name}
                            {pkg.version ? ` v${pkg.version}` : ""}
                          </Text>
                          {pkg.description ? (
                            <Text
                              textRole="footnote"
                              className="text-foreground-muted"
                              numberOfLines={2}
                            >
                              {pkg.description}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text
                                textRole="caption"
                                className="font-t3-medium text-foreground-muted"
                              >
                                {pkg.scope === "personal" ? gt("Global") : gt("Project")}
                              </Text>
                            </View>
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text
                                textRole="caption"
                                className="font-t3-medium text-foreground-muted"
                              >
                                {gt("{skills} skills · {connectors} connectors", {
                                  skills: pkg.skills.length,
                                  connectors: pkg.connectorIds.length,
                                })}
                              </Text>
                            </View>
                          </View>
                          {pkg.skills.length > 0 || pkg.connectorIds.length > 0 ? (
                            <View className="flex-row flex-wrap items-center gap-1.5 pt-1">
                              {pkg.skills.map((skill) => (
                                <Chip
                                  key={skill.id}
                                  label={`$${skill.slug}`}
                                  onPress={() => {
                                    setPackagesSheetOpen(false);
                                    setFocusedPackageId(null);
                                    onNavigateToItem("skills", skill.slug);
                                  }}
                                />
                              ))}
                              {pkg.connectorIds.map((connectorId) => (
                                <Chip
                                  key={connectorId}
                                  label={connectorId}
                                  onPress={() => {
                                    setPackagesSheetOpen(false);
                                    setFocusedPackageId(null);
                                    onNavigateToItem("connectors", connectorId);
                                  }}
                                />
                              ))}
                            </View>
                          ) : null}
                        </View>
                        <ThemedSwitch
                          accessibilityLabel={pkg.name}
                          value={pkg.enabled}
                          disabled={!canManageConnectors || isBusy}
                          onValueChange={(next) => void handleTogglePackage(pkg, next)}
                        />
                      </View>

                      {canManageConnectors ? (
                        <View className="flex-row flex-wrap items-center justify-end gap-2 px-4 pb-3">
                          {pkg.source.kind === "git" ? (
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={isBusy}
                              label={gt("Update")}
                              onPress={() => void handleRefreshPackage(pkg)}
                            />
                          ) : null}
                          <Button
                            size="compact"
                            tone="danger"
                            disabled={isBusy}
                            label={gt("Remove")}
                            onPress={() => handleUninstallPackage(pkg)}
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </ListSection>
            )}
          </FitSheet>
        </Sheet>
      ) : null}

      {oauthDeviceFlow ? (
        <Sheet
          title={gt("Sign in to {name}", { name: oauthDeviceFlow.connector.name })}
          onClose={() => setOauthDeviceFlow(null)}
        >
          <FitSheet
            header={null}
            footer={
              <View className="flex-row gap-2">
                <View className="flex-1">
                  {oauthDeviceFlow.waiting ? (
                    <Button
                      tone="secondary"
                      fullWidth
                      label={gt("Cancel sign-in")}
                      loading={busyId === `oauth-cancel:${oauthDeviceFlow.connector.id}`}
                      disabled={busyId === `oauth-cancel:${oauthDeviceFlow.connector.id}`}
                      onPress={() => void handleCancelDeviceOAuth()}
                    />
                  ) : (
                    <Button
                      tone="secondary"
                      fullWidth
                      label={gt("Close")}
                      onPress={() => setOauthDeviceFlow(null)}
                    />
                  )}
                </View>
                <View className="flex-1">
                  {oauthDeviceFlow.errorMessage ? (
                    <Button
                      tone="primary"
                      fullWidth
                      label={gt("Try again")}
                      onPress={() => void handleStartOAuth(oauthDeviceFlow.connector)}
                    />
                  ) : (
                    <Button
                      tone="primary"
                      fullWidth
                      label={gt("Open browser")}
                      onPress={() => {
                        void tryOpenExternalUrl(
                          oauthDeviceFlow.authorizationUrl,
                          "provider-auth",
                        ).then((opened) => {
                          if (!opened) {
                            setErrorMessage(gt("Could not open the sign-in link on this device."));
                          }
                        });
                      }}
                    />
                  )}
                </View>
              </View>
            }
          >
            <Text textRole="footnote" className="text-foreground-muted">
              {gt(
                "Enter this code in your browser to approve access. The server finishes signing in even if you leave the app.",
              )}
            </Text>
            <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
              <Text
                selectable
                textRole="headline"
                className="font-mono font-semibold tracking-widest text-foreground"
              >
                {oauthDeviceFlow.userCode}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={copiedDeviceCode ? gt("Copied") : gt("Copy code")}
                onPress={() => {
                  void Clipboard.setStringAsync(oauthDeviceFlow.userCode)
                    .then(() => setCopiedDeviceCode(true))
                    .catch(() => setErrorMessage(gt("Could not copy the code.")));
                }}
              />
            </View>
            <Text textRole="caption" className="font-mono text-foreground-muted">
              {oauthDeviceFlow.verificationUri}
            </Text>
            {oauthDeviceFlow.errorMessage ? (
              <ErrorBanner message={oauthDeviceFlow.errorMessage} />
            ) : oauthDeviceFlow.waiting ? (
              <View className="flex-row items-center gap-2 py-1">
                <AppActivityIndicator size="small" />
                <Text textRole="footnote" className="text-foreground-muted">
                  {gt("Waiting for browser approval…")}
                </Text>
              </View>
            ) : null}
          </FitSheet>
        </Sheet>
      ) : null}

      {oauthCallbackConnector ? (
        <Sheet
          title={gt("Finish signing in to {name}", { name: oauthCallbackConnector.name })}
          onClose={() => setOauthCallbackConnector(null)}
        >
          <FitSheet
            header={null}
            avoidsKeyboard
            footer={
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Button
                    tone="secondary"
                    fullWidth
                    label={gt("Done / Refresh")}
                    onPress={() => {
                      setOauthCallbackConnector(null);
                      refreshAll();
                    }}
                  />
                </View>
                <View className="flex-1">
                  <Button
                    tone="primary"
                    fullWidth
                    label={gt("Complete sign-in")}
                    loading={busyId === `oauth-complete:${oauthCallbackConnector.id}`}
                    disabled={
                      !oauthCallbackUrl.trim() ||
                      busyId === `oauth-complete:${oauthCallbackConnector.id}`
                    }
                    onPress={() => void handleCompleteOAuth()}
                  />
                </View>
              </View>
            }
          >
            <Text textRole="footnote" className="text-foreground-muted">
              {gt(
                "After approving access in your browser, paste the final callback URL below if the redirect could not reach your T3 server directly.",
              )}
            </Text>
            <AppTextInput
              accessibilityLabel={gt("OAuth callback URL")}
              placeholder="http://127.0.0.1:3774/oauth/mcp-connector/callback?code=...&state=..."
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              value={oauthCallbackUrl}
              onChangeText={setOauthCallbackUrl}
            />
          </FitSheet>
        </Sheet>
      ) : null}

      {localImportOpen ? (
        <Sheet title={gt("Import from local CLIs")} onClose={() => setLocalImportOpen(false)}>
          <FitSheet
            header={null}
            footer={
              <Button
                tone="primary"
                fullWidth
                label={gt("Import ({count})", { count: selectedLocalKeys.length })}
                loading={busyId === "import:local"}
                disabled={
                  scanningLocal || selectedLocalKeys.length === 0 || busyId === "import:local"
                }
                onPress={() => void handleImportLocal()}
              />
            }
          >
            <Text textRole="footnote" className="text-foreground-muted">
              {gt(
                "Read-only scan of Codex and Claude Code MCP configs on the server. Credentials stay on the server.",
              )}
            </Text>
            {scanningLocal ? (
              <View className="items-center py-8">
                <AppActivityIndicator />
              </View>
            ) : localCandidates.length === 0 ? (
              <EmptyState
                variant="plain"
                title={gt("No local MCP servers found")}
                detail={gt(
                  "Checked ~/.codex/config.toml, ~/.claude.json, and workspace .mcp.json files.",
                )}
              />
            ) : (
              <View className="gap-4">
                <ListSection>
                  {localCandidates.map((item, index) => {
                    const key = localConnectorSelectionKey(item);
                    const selected = selectedLocalKeys.includes(key);
                    return (
                      <RowPressable
                        key={key}
                        accessibilityRole="checkbox"
                        accessibilityLabel={item.name}
                        accessibilityState={{ checked: selected }}
                        onPress={() => toggleLocalSelection(key)}
                        android_ripple={{ color: rippleStyle.backgroundColor }}
                        unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                        className={cn(
                          "bg-grouped-card",
                          index > 0 && "border-t border-border-subtle",
                        )}
                      >
                        <View className="min-h-14 flex-row items-start gap-3 px-4 py-3">
                          <SymbolView
                            name={selected ? "checkmark.circle.fill" : "circle"}
                            size={20}
                            tintColorClassName={selected ? "accent-primary" : "accent-icon"}
                            type="monochrome"
                          />
                          <View className="min-w-0 flex-1 gap-1">
                            <View className="flex-row flex-wrap items-center gap-1.5">
                              <Text textRole="body" className="font-t3-medium text-foreground">
                                {item.name}
                              </Text>
                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text
                                  textRole="caption"
                                  className="font-t3-medium text-foreground-muted"
                                >
                                  {localSourceLabel(item.source)}
                                </Text>
                              </View>
                              {item.alreadyConfigured ? (
                                <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                  <Text
                                    textRole="caption"
                                    className="font-t3-medium text-foreground-muted"
                                  >
                                    {gt("Already added")}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            <Text
                              className="font-mono text-2xs text-foreground-muted"
                              numberOfLines={2}
                            >
                              {item.summary}
                            </Text>
                          </View>
                        </View>
                      </RowPressable>
                    );
                  })}
                </ListSection>

                <ListSection>
                  <ListToggleRow
                    label={gt("Enable imported connectors immediately")}
                    value={localImportEnabled}
                    onValueChange={setLocalImportEnabled}
                  />
                  {localCandidates.some(
                    (item) =>
                      item.alreadyConfigured &&
                      selectedLocalKeys.includes(localConnectorSelectionKey(item)),
                  ) ? (
                    <View className="border-t border-border-subtle">
                      <ListToggleRow
                        label={gt("Overwrite already added connectors")}
                        value={localImportOverwrite}
                        onValueChange={setLocalImportOverwrite}
                      />
                    </View>
                  ) : null}
                </ListSection>
              </View>
            )}
          </FitSheet>
        </Sheet>
      ) : null}
      {pendingRegistryEntry && pendingOption ? (
        <Sheet
          title={gt("Review and add {name}", { name: pendingRegistryEntry.title })}
          onClose={() => {
            if (!savingRegistryEntry) setPendingRegistryEntry(null);
          }}
        >
          <FitSheet header={null}>
            <View className="gap-4 pb-4">
              <View className="flex-row items-center gap-3 rounded-xl bg-grouped-card px-4 py-3">
                <ConnectorTileIcon
                  iconUrl={pendingRegistryEntry.iconUrl}
                  darkIconUrl={pendingRegistryEntry.darkIconUrl}
                  transportKind={pendingOption.kind}
                />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text
                    textRole="body"
                    className="font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {pendingRegistryEntry.title}
                  </Text>
                  <Text
                    textRole="caption"
                    className="font-mono text-2xs text-foreground-muted"
                    numberOfLines={1}
                  >
                    {`${trustTierLabel(pendingRegistryEntry.trustTier)} · ${pendingRegistryEntry.serverName} · v${pendingRegistryEntry.version}`}
                  </Text>
                </View>
                {primaryRegistryDocsUrl(pendingRegistryEntry) ? (
                  <Chip
                    label={gt("Docs")}
                    onPress={() => {
                      const docs = primaryRegistryDocsUrl(pendingRegistryEntry);
                      if (docs) void tryOpenExternalUrl(docs);
                    }}
                  />
                ) : null}
              </View>

              {pendingRegistryEntry.trustTier === "community_namespace" ||
              pendingOption.kind === "stdio" ? (
                <Notice
                  tone="danger"
                  message={
                    pendingOption.kind === "stdio"
                      ? gt(
                          "This local stdio connector runs a command on your host machine. Review the pinned package and arguments before adding.",
                        )
                      : gt(
                          "Official MCP Registry listings verify namespace ownership only and are not code audited. Review the URL before connecting.",
                        )
                  }
                />
              ) : null}

              {pendingRegistryEntry.installOptions.length > 1 ? (
                <View className="gap-1.5">
                  <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                    {gt("Install method")}
                  </Text>
                  <SegmentedControl
                    size="compact"
                    options={pendingRegistryEntry.installOptions.map((option, index) => ({
                      value: index,
                      label: installOptionLabel(option),
                    }))}
                    selected={pendingOptionIndex}
                    onSelect={(index) => applyPendingRegistryOption(pendingRegistryEntry, index)}
                  />
                </View>
              ) : null}

              <ListSection title={gt("Details")}>
                <View className="gap-2.5 bg-grouped-card px-4 py-3">
                  <View className="gap-1">
                    <Text textRole="caption" className="text-foreground-muted">
                      {gt("Name")}
                    </Text>
                    <AppTextInput
                      value={pendingConnName}
                      onChangeText={setPendingConnName}
                      placeholder={pendingRegistryEntry.title}
                      className="rounded-lg bg-subtle px-3 py-2 text-foreground"
                    />
                  </View>
                  <View className="gap-1">
                    <Text textRole="caption" className="text-foreground-muted">
                      {gt("Connector ID")}
                    </Text>
                    <AppTextInput
                      value={pendingConnId}
                      onChangeText={setPendingConnId}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={suggestRegistryConnectorId(pendingRegistryEntry)}
                      className="rounded-lg bg-subtle px-3 py-2 font-mono text-foreground"
                    />
                  </View>
                  {pendingHttpOption ? (
                    <View className="gap-1">
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt("Server URL")}
                      </Text>
                      <Text textRole="footnote" className="font-mono text-foreground">
                        {pendingExpandedUrl.url}
                      </Text>
                    </View>
                  ) : pendingStdioOption ? (
                    <View className="gap-1">
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt("Command preview")}
                      </Text>
                      <Text textRole="footnote" className="font-mono text-foreground">
                        {formatCommandPreview(pendingStdioOption.command, pendingStdioOption.args)}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </ListSection>

              {pendingHttpOption && pendingHttpOption.urlVariables.length > 0 ? (
                <ListSection title={gt("URL parameters")}>
                  <View className="gap-2.5 bg-grouped-card px-4 py-3">
                    {pendingHttpOption.urlVariables.map((field) => (
                      <View key={field.name} className="gap-1">
                        <Text textRole="caption" className="font-mono text-foreground">
                          {`{${field.name}} *`}
                        </Text>
                        <AppTextInput
                          value={pendingUrlVars[field.name] ?? ""}
                          onChangeText={(value) =>
                            setPendingUrlVars((current) => ({ ...current, [field.name]: value }))
                          }
                          secureTextEntry={field.isSecret}
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholder={field.defaultValue || field.name}
                          className="rounded-lg bg-subtle px-3 py-2 text-foreground"
                        />
                      </View>
                    ))}
                  </View>
                </ListSection>
              ) : null}

              {pendingHttpOption && pendingAuthMode === "bearer" ? (
                <ListSection title={gt("Authentication")}>
                  <View className="gap-1.5 bg-grouped-card px-4 py-3">
                    <Text textRole="caption" className="text-foreground-muted">
                      {pendingHttpOption.bearerRequired
                        ? gt("Bearer token (required)")
                        : gt("Bearer token (optional)")}
                    </Text>
                    <AppTextInput
                      value={pendingBearerToken}
                      onChangeText={setPendingBearerToken}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder={gt("Stored securely outside connectors.json")}
                      className="rounded-lg bg-subtle px-3 py-2 text-foreground"
                    />
                  </View>
                </ListSection>
              ) : null}

              {pendingHttpOption && pendingHttpOption.headers.length > 0 ? (
                <ListSection title={gt("Declared HTTP headers")}>
                  <View className="gap-2.5 bg-grouped-card px-4 py-3">
                    {pendingHttpOption.headers.map((field) => (
                      <View key={field.name} className="gap-1">
                        <Text textRole="caption" className="font-mono text-foreground">
                          {field.isRequired ? `${field.name} *` : field.name}
                        </Text>
                        <AppTextInput
                          value={pendingHeaderValues[field.name] ?? ""}
                          onChangeText={(value) =>
                            setPendingHeaderValues((current) => ({
                              ...current,
                              [field.name]: value,
                            }))
                          }
                          secureTextEntry={field.isSecret}
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholder={
                            field.isSecret
                              ? gt("Stored securely outside connectors.json")
                              : (field.defaultValue ?? field.name)
                          }
                          className="rounded-lg bg-subtle px-3 py-2 text-foreground"
                        />
                      </View>
                    ))}
                  </View>
                </ListSection>
              ) : null}

              {pendingStdioOption && pendingStdioOption.envVars.length > 0 ? (
                <ListSection title={gt("Declared environment variables")}>
                  <View className="gap-2.5 bg-grouped-card px-4 py-3">
                    {pendingStdioOption.envVars.map((field) => (
                      <View key={field.name} className="gap-1">
                        <Text textRole="caption" className="font-mono text-foreground">
                          {field.isRequired ? `${field.name} *` : field.name}
                        </Text>
                        <AppTextInput
                          value={pendingEnvValues[field.name] ?? ""}
                          onChangeText={(value) =>
                            setPendingEnvValues((current) => ({ ...current, [field.name]: value }))
                          }
                          secureTextEntry={field.isSecret}
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholder={
                            field.isSecret
                              ? gt("Stored securely outside connectors.json")
                              : (field.defaultValue ?? field.name)
                          }
                          className="rounded-lg bg-subtle px-3 py-2 text-foreground"
                        />
                      </View>
                    ))}
                  </View>
                </ListSection>
              ) : null}

              <View className="flex-row justify-end gap-2 pt-1">
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={savingRegistryEntry}
                  label={gt("Cancel")}
                  onPress={() => setPendingRegistryEntry(null)}
                />
                <Button
                  size="compact"
                  loading={savingRegistryEntry}
                  disabled={!canConfirmRegistryInstall}
                  label={gt("Confirm & add")}
                  onPress={() => void handleConfirmRegistryInstall()}
                />
              </View>
            </View>
          </FitSheet>
        </Sheet>
      ) : null}
    </ScrollView>
  );
}
