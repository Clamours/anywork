import { useAtomValue } from "@effect/atom-react";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import {
  filterCustomizeSkills,
  humanizeSkillDisplayName,
  normalizeCustomizeTab,
  reconcileCustomizeSkills,
  type CustomizeTab,
} from "@t3tools/client-runtime/customize-skills";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type DiscoveredLocalMcpConnector,
  type EnvironmentId,
  type ManagedSkillSummary,
  type McpConnectorCatalogEntry,
  type McpConnectorId,
  type McpConnectorView,
  type McpLocalConfigSource,
  type PluginId,
  type PluginPackageView,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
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
import { createNewTaskDraft, setComposerDraftText } from "../../state/use-composer-drafts";
import { useWorkspaceState } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { isMobileScratchProject } from "./mobileWorkModel";
import { SkillTileIcon } from "./SkillTileIcon";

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
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState("");
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [localCandidates, setLocalCandidates] = useState<
    ReadonlyArray<DiscoveredLocalMcpConnector>
  >([]);
  const [selectedLocalKeys, setSelectedLocalKeys] = useState<ReadonlyArray<string>>([]);
  const [localImportEnabled, setLocalImportEnabled] = useState(true);
  const [localImportOverwrite, setLocalImportOverwrite] = useState(false);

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
    pluginsEnvironment.listConnectors({ environmentId, input: {} }),
  );
  const packagesQuery = useEnvironmentQuery(
    pluginsEnvironment.listPackages({ environmentId, input: { spaceRoots } }),
  );
  const skillsQuery = useEnvironmentQuery(
    pluginsEnvironment.listSkills({ environmentId, input: { spaceRoots } }),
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
  const importLocalConnectors = useAtomCommand(
    pluginsEnvironment.importLocalConnectors,
    "import local CLI MCP servers",
  );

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

  const connectors = connectorsQuery.data?.connectors ?? [];
  const catalog = connectorsQuery.data?.catalog ?? [];
  const packages = packagesQuery.data?.packages ?? [];
  const managedSkills = skillsQuery.data?.skills ?? [];

  const configuredIds = new Set<string>(connectors.map((c) => c.id));
  const query = searchQuery.trim().toLowerCase();

  const filteredConnectors = connectors.filter((c) => {
    if (!query) return true;
    return `${c.name} ${c.id} ${c.description ?? ""} ${c.pluginId ?? ""}`
      .toLowerCase()
      .includes(query);
  });
  const filteredCatalog = catalog.filter((entry) => {
    if (!query) return true;
    return `${entry.name} ${entry.id} ${entry.description} ${entry.category}`
      .toLowerCase()
      .includes(query);
  });

  const reconciledSkills = reconcileCustomizeSkills({
    managedSkills,
    managedEnvironmentId: environmentId,
    environments: [
      {
        environmentId,
        environmentLabel,
        providers: serverConfig?.providers ?? [],
      },
    ],
    resolveProviderDisplayName: resolveProviderInstanceDisplayName,
  });

  const filteredSkills = filterCustomizeSkills(reconciledSkills, {
    scope: "all",
    providerDisplayName: null,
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
    if (result._tag === "Success") {
      setOauthCallbackConnector(connector);
      setOauthCallbackUrl("");
      const opened = await tryOpenExternalUrl(result.value.authorizationUrl, "provider-auth");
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
    } else {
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
    if (!canWriteSkills || skill.pluginId) return;
    Dialog.alert(
      gt("Delete /{slug}?", { slug: skill.slug }),
      gt("This deletes the SKILL.md file and its assistant projections."),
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

  const handleLaunchSkillSlug = (slug: string, spaceRoot?: string) => {
    const targetProject =
      (spaceRoot
        ? envProjects.find((project) => project.workspaceRoot === spaceRoot)
        : undefined) ?? envProjects[0];
    if (!targetProject) {
      setNoticeMessage(gt("Add a project first to run /{slug} in chat.", { slug }));
      return;
    }
    const draftKey = createNewTaskDraft({
      environmentId: targetProject.environmentId,
      projectId: targetProject.id,
    });
    setComposerDraftText(draftKey, `/${slug} `);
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
    app: gt("Built-in"),
    repo: gt("Project"),
    project: gt("Project"),
    personal: gt("Personal"),
    system: gt("Built-in"),
    other: gt("Custom"),
  } as const;

  const loading =
    (section === "connectors" && connectorsQuery.isPending && !connectorsQuery.data) ||
    (section === "skills" &&
      skillsQuery.isPending &&
      !skillsQuery.data &&
      reconciledSkills.discovered.length === 0);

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
                      <View className="size-9 items-center justify-center rounded-xl bg-subtle">
                        <SymbolView
                          name={isHttp ? "globe" : "terminal"}
                          size={18}
                          tintColorClassName="accent-icon"
                          type="monochrome"
                        />
                      </View>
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

          {filteredCatalog.length > 0 ? (
            <ListSection title={gt("Official Remote MCP Catalog")}>
              {filteredCatalog.map((entry, index) => {
                const installed = configuredIds.has(entry.id);
                const isBusy = busyId === `catalog:${entry.id}`;
                return (
                  <View
                    key={entry.id}
                    className={cn(
                      "flex-row items-center gap-3 bg-grouped-card px-4 py-3",
                      index > 0 && "border-t border-border-subtle",
                    )}
                  >
                    <View className="size-9 items-center justify-center rounded-xl bg-subtle">
                      <SymbolView
                        name="cable.connector"
                        size={17}
                        tintColorClassName="accent-icon"
                        type="monochrome"
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text
                        textRole="body"
                        className="font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {entry.name}
                      </Text>
                      <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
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
        </View>
      ) : null}

      {section === "skills" && !loading ? (
        reconciledSkills.scopeCounts.all === 0 ? (
          <EmptyState
            variant="plain"
            title={gt("No skills discovered yet")}
            detail={gt(
              "Create SKILL.md workflows or import packages on desktop or web to sync them across all assistants.",
            )}
          />
        ) : filteredSkills.totalCount === 0 ? (
          <EmptyState
            variant="plain"
            title={gt("No matching skills")}
            detail={gt("Try another search term to find skills in this environment.")}
          />
        ) : (
          <View className="gap-5">
            {filteredSkills.managed.length > 0 ? (
              <ListSection
                title={gt("Managed by AnyWork ({count})", {
                  count: filteredSkills.managed.length,
                })}
              >
                {filteredSkills.managed.map((entry, index) => {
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
                            /{skill.slug}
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
                                {skill.scope === "personal" ? gt("Personal") : gt("Project")}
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
                            {entry.syncedProviders.length > 0 ? (
                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text
                                  textRole="caption"
                                  className="font-t3-medium text-foreground-muted"
                                >
                                  {entry.syncedProviders
                                    .map((p) => p.providerDisplayName)
                                    .join(" · ")}
                                </Text>
                              </View>
                            ) : null}
                            {(skill.assetCount ?? 0) > 0 ? (
                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text
                                  textRole="caption"
                                  className="font-t3-medium text-foreground-muted"
                                >
                                  {gt("{count, plural, one {{count} file} other {{count} files}}", {
                                    count: skill.assetCount ?? 0,
                                  })}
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
                          onPress={() => handleLaunchSkillSlug(skill.slug, skill.spaceRoot)}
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
                })}
              </ListSection>
            ) : null}

            {filteredSkills.discovered.length > 0 ? (
              <ListSection
                title={gt(
                  "{count, plural, one {{count} discovered skill} other {{count} discovered skills}}",
                  { count: filteredSkills.discovered.length },
                )}
              >
                {filteredSkills.discovered.map((entry, index) => {
                  const providerNames = entry.providers
                    .map((provider) => provider.providerDisplayName)
                    .join(" · ");
                  const description =
                    entry.skill.shortDescription?.trim() || entry.skill.description?.trim() || "";
                  return (
                    <View
                      key={entry.id}
                      className={cn(
                        "bg-grouped-card",
                        index > 0 && "border-t border-border-subtle",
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
                            /{entry.skill.name}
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
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text
                                textRole="caption"
                                className="font-t3-medium text-foreground-muted"
                              >
                                {providerNames}
                              </Text>
                            </View>
                          </View>
                        </View>
                        <Chip
                          label={gt("New chat")}
                          icon="square.and.pencil"
                          onPress={() => handleLaunchSkillSlug(entry.skill.name)}
                        />
                      </View>
                    </View>
                  );
                })}
              </ListSection>
            ) : null}
          </View>
        )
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
                                {pkg.scope === "personal" ? gt("Personal") : gt("Project")}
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
                                  label={`/${skill.slug}`}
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
    </ScrollView>
  );
}
