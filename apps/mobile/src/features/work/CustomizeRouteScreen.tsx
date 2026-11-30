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
import { useState } from "react";
import { Pressable, ScrollView as HorizontalScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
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
      return "bg-emerald-500";
    case "auth_required":
      return "bg-amber-500";
    case "error":
      return "bg-rose-500";
    case "connecting":
      return "bg-sky-500";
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

  const tabs: ReadonlyArray<{ readonly id: CustomizeTab; readonly label: string }> = [
    { id: "connectors", label: gt("Connectors") },
    { id: "skills", label: gt("Skills") },
  ];

  return (
    <View className="flex-1 bg-screen">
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
      <ScreenContent>
        <HorizontalScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="max-h-12 border-b border-border bg-card"
          contentContainerClassName="items-center gap-2 px-4 py-2"
        >
          {tabs.map((tab) => {
            const active = section === tab.id;
            return (
              <Pressable
                key={tab.id}
                onPress={() => {
                  setSection(tab.id);
                  setSearchQuery("");
                }}
                className={cn("rounded-full px-3.5 py-1", active ? "bg-primary" : "bg-subtle")}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-xs",
                    active ? "text-primary-foreground" : "text-foreground",
                  )}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
          {environments.length > 1
            ? environments.map((env) => {
                const selected = activeEnvironment?.environmentId === env.environmentId;
                return (
                  <Pressable
                    key={env.environmentId}
                    onPress={() => setSelectedEnvId(env.environmentId)}
                    className={cn(
                      "rounded-full border px-3 py-1",
                      selected ? "border-primary bg-subtle" : "border-border bg-card",
                    )}
                  >
                    <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                      {env.environmentLabel}
                    </Text>
                  </Pressable>
                );
              })
            : null}
        </HorizontalScrollView>

        {activeEnvironment === null ? (
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState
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
            onNavigateToItem={(nextTab, nextQuery) => {
              setSection(nextTab);
              setSearchQuery(nextQuery);
            }}
          />
        )}
      </ScreenContent>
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
  readonly onNavigateToItem: (tab: CustomizeTab, query: string) => void;
}) {
  const {
    environmentId,
    environmentLabel,
    section,
    searchQuery,
    initialPackageId,
    bottomInset,
    onNavigateToItem,
  } = props;
  const gt = useGT();
  const projects = useProjects();
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const selectDetail = useSelectWorkspaceDetail();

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
      contentContainerClassName="gap-3 px-4 pt-3"
      contentContainerStyle={{ paddingBottom: Math.max(bottomInset, 18) + 24 }}
    >
      {errorMessage ? <ErrorBanner message={errorMessage} /> : null}
      {noticeMessage ? <Notice tone="default" message={noticeMessage} /> : null}

      {packages.length > 0 ? (
        <Pressable
          onPress={() => openPackagesSheet(null)}
          className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-2.5"
        >
          <View className="flex-row items-center gap-2.5">
            <SymbolView name="cube" size={15} tintColorClassName="accent-icon" type="monochrome" />
            <Text className="font-t3-medium text-xs text-foreground">
              {gt("Imported packages ({count})", { count: packages.length })}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
      ) : null}

      {loading ? (
        <View className="items-center py-12">
          <AppActivityIndicator />
        </View>
      ) : null}

      {section === "connectors" && !loading ? (
        <>
          <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3.5">
            <View className="h-9 w-9 items-center justify-center rounded-xl bg-subtle">
              <SymbolView
                name="cable.connector"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="font-t3-bold text-sm text-foreground">
                {gt("Use AnyWork MCP Hub exclusively")}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt(
                  "Disable local Codex, Claude Code, Cursor, and fx MCP configs (plus hosted Codex/Claude connectors) so sessions only use connectors enabled here.",
                )}
              </Text>
            </View>
            <ThemedSwitch
              value={isolateProviderMcpServers}
              disabled={!canUpdateSettings || busyId === "setting:isolate-mcp"}
              onValueChange={(next) => void handleToggleIsolateProviderMcp(next)}
            />
          </View>

          <View className="flex-row items-center justify-between gap-2">
            <Text className="font-t3-semibold text-xs uppercase tracking-wider text-foreground-muted">
              {gt("Connected MCP Hub ({count})", { count: filteredConnectors.length })}
            </Text>
            {canManageConnectors ? (
              <View className="flex-row items-center gap-1.5">
                <Pressable
                  onPress={() => void handleOpenLocalImport()}
                  className="flex-row items-center gap-1 rounded-full bg-subtle px-3 py-1"
                >
                  <SymbolView
                    name="tray.and.arrow.down"
                    size={12}
                    tintColorClassName="accent-foreground"
                    type="monochrome"
                  />
                  <Text className="font-t3-medium text-xs text-foreground">{gt("Import CLI")}</Text>
                </Pressable>
                <Pressable
                  onPress={() => void handleRefreshHub()}
                  disabled={busyId === "refresh:hub"}
                  className="flex-row items-center gap-1 rounded-full bg-subtle px-3 py-1"
                >
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-foreground"
                    type="monochrome"
                  />
                  <Text className="font-t3-medium text-xs text-foreground">{gt("Reconnect")}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>

          {filteredConnectors.length === 0 ? (
            <View className="rounded-2xl border border-border bg-card p-5">
              <EmptyState
                title={gt("No connectors configured")}
                detail={gt(
                  "Add an official remote MCP connector below or configure a custom HTTP/stdio server on desktop or web.",
                )}
              />
            </View>
          ) : (
            filteredConnectors.map((connector) => {
              const isBusy =
                busyId === `conn:${connector.id}` || busyId === `oauth:${connector.id}`;
              const isHttp = connector.transport.kind === "http";
              return (
                <View
                  key={connector.id}
                  className="overflow-hidden rounded-2xl border border-border bg-card"
                >
                  <View className="flex-row items-start gap-3 px-4 py-3.5">
                    <View className="h-9 w-9 items-center justify-center rounded-xl bg-subtle">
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
                            "h-2 w-2 rounded-full",
                            connectorStatusTone(connector.status),
                          )}
                        />
                        <Text
                          className="flex-1 font-t3-bold text-base text-foreground"
                          numberOfLines={1}
                        >
                          {connector.name}
                        </Text>
                      </View>
                      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                        {connector.description ??
                          (connector.transport.kind === "http"
                            ? connector.transport.url
                            : connector.transport.command)}
                      </Text>
                      <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                        <View className="rounded-md bg-subtle px-1.5 py-0.5">
                          <Text className="font-t3-medium text-2xs text-foreground-muted">
                            {statusLabel(connector.status)}
                          </Text>
                        </View>
                        <View className="rounded-md bg-subtle px-1.5 py-0.5">
                          <Text className="font-t3-medium text-2xs text-foreground-muted">
                            {gt("{count} tools", { count: connector.toolCount })}
                          </Text>
                        </View>
                        {connector.uiAppCount > 0 ? (
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text className="font-t3-medium text-2xs text-primary-text">
                              {gt("{count} UI apps", { count: connector.uiAppCount })}
                            </Text>
                          </View>
                        ) : null}
                        {connector.pluginId ? (
                          <Pressable
                            onPress={() => openPackagesSheet(connector.pluginId)}
                            className="rounded-md bg-subtle px-1.5 py-0.5"
                          >
                            <Text className="font-t3-medium text-2xs text-primary-text">
                              {connector.pluginId}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                      {connector.errorMessage ? (
                        <Text className="pt-0.5 text-xs text-danger" numberOfLines={2}>
                          {connector.errorMessage}
                        </Text>
                      ) : null}
                    </View>
                    <ThemedSwitch
                      value={connector.enabled}
                      disabled={!canManageConnectors || isBusy}
                      onValueChange={(next) => void handleToggleConnector(connector, next)}
                    />
                  </View>

                  {canManageConnectors ? (
                    <View className="flex-row items-center justify-end gap-3 border-t border-border bg-subtle px-4 py-2">
                      {connector.transport.kind === "http" &&
                      connector.transport.authMode === "oauth" ? (
                        <>
                          {!connector.oauthState?.connected ||
                          connector.status === "auth_required" ||
                          connector.status === "error" ? (
                            <Pressable
                              disabled={isBusy}
                              onPress={() => void handleStartOAuth(connector)}
                            >
                              <Text className="font-t3-medium text-xs text-primary-text">
                                {connector.oauthState?.connected || connector.oauthState?.expired
                                  ? gt("Reconnect")
                                  : gt("Sign in")}
                              </Text>
                            </Pressable>
                          ) : null}
                          {connector.oauthState?.connected ? (
                            <Pressable
                              disabled={isBusy}
                              onPress={() => void handleDisconnectOAuth(connector)}
                            >
                              <Text className="font-t3-medium text-xs text-foreground-muted">
                                {gt("Sign out")}
                              </Text>
                            </Pressable>
                          ) : null}
                        </>
                      ) : null}
                      <Pressable disabled={isBusy} onPress={() => handleDeleteConnector(connector)}>
                        <Text className="font-t3-medium text-xs text-danger">{gt("Remove")}</Text>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              );
            })
          )}

          {filteredCatalog.length > 0 ? (
            <>
              <Text className="pt-3 font-t3-semibold text-xs uppercase tracking-wider text-foreground-muted">
                {gt("Official Remote MCP Catalog")}
              </Text>
              {filteredCatalog.map((entry) => {
                const installed = configuredIds.has(entry.id);
                const isBusy = busyId === `catalog:${entry.id}`;
                return (
                  <View
                    key={entry.id}
                    className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3"
                  >
                    <View className="h-9 w-9 items-center justify-center rounded-xl bg-subtle">
                      <SymbolView
                        name="cable.connector"
                        size={17}
                        tintColorClassName="accent-icon"
                        type="monochrome"
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="font-t3-bold text-sm text-foreground" numberOfLines={1}>
                        {entry.name}
                      </Text>
                      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                        {entry.description}
                      </Text>
                    </View>
                    {installed ? (
                      <View className="rounded-full bg-subtle px-2.5 py-1">
                        <Text className="font-t3-medium text-2xs text-foreground-muted">
                          {gt("Added")}
                        </Text>
                      </View>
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
            </>
          ) : null}
        </>
      ) : null}

      {section === "skills" && !loading ? (
        reconciledSkills.scopeCounts.all === 0 ? (
          <View className="py-12">
            <EmptyState
              title={gt("No skills discovered yet")}
              detail={gt(
                "Create SKILL.md workflows or import packages on desktop or web to sync them across all assistants.",
              )}
            />
          </View>
        ) : filteredSkills.totalCount === 0 ? (
          <View className="py-12">
            <EmptyState
              title={gt("No matching skills")}
              detail={gt("Try another search term to find skills in this environment.")}
            />
          </View>
        ) : (
          <>
            {filteredSkills.managed.length > 0 ? (
              <>
                <Text className="font-t3-semibold text-xs uppercase tracking-wider text-foreground-muted">
                  {gt("Managed by AnyWork ({count})", { count: filteredSkills.managed.length })}
                </Text>
                {filteredSkills.managed.map((entry) => {
                  const skill = entry.skill;
                  const isBusy = busyId === `skill:${skill.id}`;
                  return (
                    <View
                      key={skill.id}
                      className="overflow-hidden rounded-2xl border border-border bg-card"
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
                            className="font-t3-bold text-base text-foreground"
                            numberOfLines={1}
                          >
                            {skill.displayName}
                          </Text>
                          <Text
                            className="font-t3-mono text-2xs text-foreground-muted"
                            numberOfLines={1}
                          >
                            /{skill.slug}
                          </Text>
                          {skill.description ? (
                            <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                              {skill.description}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
                                {skill.scope === "personal" ? gt("Personal") : gt("Project")}
                              </Text>
                            </View>
                            {skill.pluginId ? (
                              <Pressable
                                onPress={() => openPackagesSheet(skill.pluginId)}
                                className="rounded-md bg-subtle px-1.5 py-0.5"
                              >
                                <Text className="font-t3-medium text-2xs text-primary-text">
                                  {skill.pluginId}
                                </Text>
                              </Pressable>
                            ) : null}
                            {entry.syncedProviders.length > 0 ? (
                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text className="font-t3-medium text-2xs text-foreground-muted">
                                  {entry.syncedProviders
                                    .map((p) => p.providerDisplayName)
                                    .join(" · ")}
                                </Text>
                              </View>
                            ) : null}
                            {(skill.assetCount ?? 0) > 0 ? (
                              <View className="rounded-md bg-subtle px-1.5 py-0.5">
                                <Text className="font-t3-medium text-2xs text-foreground-muted">
                                  {gt("{count, plural, one {{count} file} other {{count} files}}", {
                                    count: skill.assetCount ?? 0,
                                  })}
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </View>
                        <ThemedSwitch
                          value={skill.enabled}
                          disabled={!canWriteSkills || isBusy}
                          onValueChange={(next) => void handleToggleSkill(skill, next)}
                        />
                      </View>

                      <View className="flex-row items-center justify-end gap-3 border-t border-border bg-subtle px-4 py-2">
                        <Pressable
                          onPress={() => handleLaunchSkillSlug(skill.slug, skill.spaceRoot)}
                        >
                          <Text className="font-t3-medium text-xs text-primary-text">
                            {gt("New chat")}
                          </Text>
                        </Pressable>
                        {canWriteSkills && !skill.pluginId ? (
                          <Pressable disabled={isBusy} onPress={() => handleDeleteSkill(skill)}>
                            <Text className="font-t3-medium text-xs text-danger">
                              {gt("Delete")}
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </>
            ) : null}

            {filteredSkills.discovered.length > 0 ? (
              <>
                <Text
                  className={cn(
                    "font-t3-semibold text-xs uppercase tracking-wider text-foreground-muted",
                    filteredSkills.managed.length > 0 && "pt-2",
                  )}
                >
                  {gt(
                    "{count, plural, one {{count} discovered skill} other {{count} discovered skills}}",
                    { count: filteredSkills.discovered.length },
                  )}
                </Text>
                {filteredSkills.discovered.map((entry) => {
                  const providerNames = entry.providers
                    .map((provider) => provider.providerDisplayName)
                    .join(" · ");
                  const description =
                    entry.skill.shortDescription?.trim() || entry.skill.description?.trim() || "";
                  return (
                    <View
                      key={entry.id}
                      className="overflow-hidden rounded-2xl border border-border bg-card"
                    >
                      <View className="flex-row items-start gap-3 px-4 py-3.5">
                        <SkillTileIcon skill={entry.skill} environmentId={environmentId} />
                        <View className="min-w-0 flex-1 gap-1">
                          <Text
                            className="font-t3-bold text-base text-foreground"
                            numberOfLines={1}
                          >
                            {humanizeSkillDisplayName(entry.skill)}
                          </Text>
                          <Text
                            className="font-t3-mono text-2xs text-foreground-muted"
                            numberOfLines={1}
                          >
                            /{entry.skill.name}
                          </Text>
                          {description ? (
                            <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                              {description}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
                                {sourceLabels[entry.sourceKind]}
                              </Text>
                            </View>
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
                                {providerNames}
                              </Text>
                            </View>
                          </View>
                        </View>
                      </View>
                      <View className="flex-row items-center justify-end gap-3 border-t border-border bg-subtle px-4 py-2">
                        <Pressable onPress={() => handleLaunchSkillSlug(entry.skill.name)}>
                          <Text className="font-t3-medium text-xs text-primary-text">
                            {gt("New chat")}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
              </>
            ) : null}
          </>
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
                title={gt("No packages imported")}
                detail={gt(
                  "Import Git repositories or JSON bundles with skills and MCP connectors from desktop or web.",
                )}
              />
            ) : (
              <View className="gap-2.5">
                {sortedPackages.map((pkg) => {
                  const isBusy = busyId === `pkg:${pkg.id}`;
                  const isFocused = focusedPackageId === pkg.id;
                  return (
                    <View
                      key={pkg.id}
                      className={cn(
                        "overflow-hidden rounded-2xl border bg-card",
                        isFocused ? "border-primary" : "border-border",
                      )}
                    >
                      <View className="flex-row items-start gap-3 px-4 py-3.5">
                        <View className="h-9 w-9 items-center justify-center rounded-xl bg-subtle">
                          <SymbolView
                            name="cube"
                            size={18}
                            tintColorClassName="accent-icon"
                            type="monochrome"
                          />
                        </View>
                        <View className="min-w-0 flex-1 gap-1">
                          <Text
                            className="font-t3-bold text-base text-foreground"
                            numberOfLines={1}
                          >
                            {pkg.name}
                            {pkg.version ? ` v${pkg.version}` : ""}
                          </Text>
                          {pkg.description ? (
                            <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                              {pkg.description}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
                                {pkg.scope === "personal" ? gt("Personal") : gt("Project")}
                              </Text>
                            </View>
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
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
                                <Pressable
                                  key={skill.id}
                                  onPress={() => {
                                    setPackagesSheetOpen(false);
                                    setFocusedPackageId(null);
                                    onNavigateToItem("skills", skill.slug);
                                  }}
                                  className="rounded-full border border-border bg-subtle px-2 py-0.5"
                                >
                                  <Text className="font-t3-mono text-2xs text-foreground">
                                    /{skill.slug}
                                  </Text>
                                </Pressable>
                              ))}
                              {pkg.connectorIds.map((connectorId) => (
                                <Pressable
                                  key={connectorId}
                                  onPress={() => {
                                    setPackagesSheetOpen(false);
                                    setFocusedPackageId(null);
                                    onNavigateToItem("connectors", connectorId);
                                  }}
                                  className="rounded-full border border-border bg-subtle px-2 py-0.5"
                                >
                                  <Text className="font-t3-mono text-2xs text-foreground">
                                    {connectorId}
                                  </Text>
                                </Pressable>
                              ))}
                            </View>
                          ) : null}
                        </View>
                        <ThemedSwitch
                          value={pkg.enabled}
                          disabled={!canManageConnectors || isBusy}
                          onValueChange={(next) => void handleTogglePackage(pkg, next)}
                        />
                      </View>

                      {canManageConnectors ? (
                        <View className="flex-row items-center justify-end gap-3 border-t border-border bg-subtle px-4 py-2">
                          {pkg.source.kind === "git" ? (
                            <Pressable
                              disabled={isBusy}
                              onPress={() => void handleRefreshPackage(pkg)}
                            >
                              <Text className="font-t3-medium text-xs text-primary-text">
                                {gt("Update")}
                              </Text>
                            </Pressable>
                          ) : null}
                          <Pressable disabled={isBusy} onPress={() => handleUninstallPackage(pkg)}>
                            <Text className="font-t3-medium text-xs text-danger">
                              {gt("Remove")}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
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
            <Text className="text-sm text-foreground-muted">
              {gt(
                "After approving access in your browser, paste the final callback URL below if the redirect could not reach your T3 server directly.",
              )}
            </Text>
            <TextInput
              accessibilityLabel={gt("OAuth callback URL")}
              placeholder="http://127.0.0.1:3774/oauth/mcp-connector/callback?code=...&state=..."
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              value={oauthCallbackUrl}
              onChangeText={setOauthCallbackUrl}
              className="rounded-xl border border-border bg-card px-3.5 py-3 text-sm text-foreground"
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
                label={gt("Import ({count})", { count: selectedLocalKeys.length })}
                loading={busyId === "import:local"}
                disabled={
                  scanningLocal || selectedLocalKeys.length === 0 || busyId === "import:local"
                }
                onPress={() => void handleImportLocal()}
              />
            }
          >
            <Text className="text-sm text-foreground-muted">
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
                title={gt("No local MCP servers found")}
                detail={gt(
                  "Checked ~/.codex/config.toml, ~/.claude.json, and workspace .mcp.json files.",
                )}
              />
            ) : (
              <View className="gap-2.5">
                {localCandidates.map((item) => {
                  const key = localConnectorSelectionKey(item);
                  const selected = selectedLocalKeys.includes(key);
                  return (
                    <Pressable
                      key={key}
                      onPress={() => toggleLocalSelection(key)}
                      className="flex-row items-start gap-3 rounded-2xl border border-border bg-card px-3.5 py-3"
                    >
                      <SymbolView
                        name={selected ? "checkmark.circle.fill" : "circle"}
                        size={20}
                        tintColorClassName={selected ? "accent-primary" : "accent-icon"}
                        type="monochrome"
                      />
                      <View className="min-w-0 flex-1 gap-1">
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          <Text className="font-t3-bold text-sm text-foreground">{item.name}</Text>
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text className="font-t3-medium text-2xs text-foreground-muted">
                              {localSourceLabel(item.source)}
                            </Text>
                          </View>
                          {item.alreadyConfigured ? (
                            <View className="rounded-md bg-subtle px-1.5 py-0.5">
                              <Text className="font-t3-medium text-2xs text-foreground-muted">
                                {gt("Already added")}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <Text
                          className="font-t3-mono text-2xs text-foreground-muted"
                          numberOfLines={2}
                        >
                          {item.summary}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}

                <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-sm text-foreground">
                      {gt("Enable imported connectors immediately")}
                    </Text>
                  </View>
                  <ThemedSwitch value={localImportEnabled} onValueChange={setLocalImportEnabled} />
                </View>

                {localCandidates.some(
                  (item) =>
                    item.alreadyConfigured &&
                    selectedLocalKeys.includes(localConnectorSelectionKey(item)),
                ) ? (
                  <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                    <View className="min-w-0 flex-1">
                      <Text className="font-t3-medium text-sm text-foreground">
                        {gt("Overwrite already added connectors")}
                      </Text>
                    </View>
                    <ThemedSwitch
                      value={localImportOverwrite}
                      onValueChange={setLocalImportOverwrite}
                    />
                  </View>
                ) : null}
              </View>
            )}
          </FitSheet>
        </Sheet>
      ) : null}
    </ScrollView>
  );
}
