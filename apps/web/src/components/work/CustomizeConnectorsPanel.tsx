import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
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
import {
  DEFAULT_SERVER_SETTINGS,
  type DiscoveredLocalMcpConnector,
  type EnvironmentId,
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
  type ServerSettings,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  AppWindowIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  KeyRoundIcon,
  Loader2Icon,
  LockIcon,
  PackageIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  StarIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { pluginsEnvironment } from "../../state/plugins";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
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
import { ConnectorIcon } from "./ConnectorIcon";
import type { CustomizeSpaceOption } from "./CustomizePackagesDialog";
import { WorkSection } from "./WorkPageChrome";

const COLLAPSED_BUILTIN_COUNT = 8;
const REGISTRY_PAGE_LIMIT = 24;
const COMMUNITY_SUGGESTIONS = ["filesystem", "postgres", "playwright", "firecrawl"] as const;

type ActiveOAuthDialogState =
  | {
      readonly kind: "authorization_code";
      readonly connector: McpConnectorView;
      readonly authorizationUrl: string;
    }
  | {
      readonly kind: "device_code";
      readonly connector: McpConnectorView;
      readonly flowId: string;
      readonly authorizationUrl: string;
      readonly verificationUri: string;
      readonly userCode: string;
      readonly waiting: boolean;
      readonly errorMessage?: string;
    };

export interface CustomizeConnectorsPanelHandle {
  readonly openAddCustom: () => void;
  readonly openLocalImport: () => void;
}

interface CustomizeConnectorsPanelProps {
  readonly environmentId: EnvironmentId | null;
  readonly spaces: ReadonlyArray<CustomizeSpaceOption>;
  readonly query: string;
  readonly onQueryChange?: (nextQuery: string) => void;
  readonly actionsRef?: RefObject<CustomizeConnectorsPanelHandle | null>;
  readonly onOpenPackage: (packageId: PluginId) => void;
  readonly onDataChanged?: () => void;
}

const defaultServerSettingsAtom = Atom.make<ServerSettings | null>(null);

function localConnectorSelectionKey(item: {
  readonly source: McpLocalConfigSource;
  readonly sourcePath: string;
  readonly name: string;
}): string {
  return `${item.source}:${item.sourcePath}:${item.name}`;
}

function parseKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const sep = trimmed.indexOf("=") !== -1 ? trimmed.indexOf("=") : trimmed.indexOf(":");
    if (sep <= 0) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

function formatKeyValueLines(record: Readonly<Record<string, string>>): string {
  return Object.entries(record)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function parseArgsLine(raw: string): Array<string> {
  const tokens: Array<string> = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quote === '"') {
      if (ch === "\\" && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
        current += raw[i + 1] ?? "";
        i++;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
    } else if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function formatArgsLine(args: ReadonlyArray<string>): string {
  return args
    .map((arg) =>
      arg.length === 0 || /[\s"'\\]/.test(arg)
        ? `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
        : arg,
    )
    .join(" ");
}

export function CustomizeConnectorsPanel({
  environmentId,
  spaces,
  query,
  onQueryChange,
  actionsRef,
  onOpenPackage,
  onDataChanged,
}: CustomizeConnectorsPanelProps) {
  const gt = useGT();
  const messages = useMessages();

  const spaceRoots = spaces
    .filter((space) => space.environmentId === environmentId)
    .map((space) => space.workspaceRoot);

  const connectorsQuery = useEnvironmentQuery(
    environmentId ? pluginsEnvironment.listConnectors({ environmentId, input: {} }) : null,
  );

  const canManage =
    useAtomValue(pluginsEnvironment.upsertConnector.permissionAtom(environmentId)) === true &&
    environmentId !== null;
  const serverSettings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : defaultServerSettingsAtom,
  );
  const isolateProviderMcpServers =
    serverSettings?.isolateProviderMcpServers ?? DEFAULT_SERVER_SETTINGS.isolateProviderMcpServers;
  const canUpdateSettings =
    useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId)) === true &&
    environmentId !== null;

  const updateServerSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "update MCP isolation setting",
  );
  const upsertConnector = useAtomCommand(pluginsEnvironment.upsertConnector, "save MCP connector");
  const deleteConnector = useAtomCommand(
    pluginsEnvironment.deleteConnector,
    "delete MCP connector",
  );
  const setConnectorEnabled = useAtomCommand(
    pluginsEnvironment.setConnectorEnabled,
    "toggle MCP connector",
  );
  const refreshConnectors = useAtomCommand(
    pluginsEnvironment.refreshConnectors,
    "refresh MCP connectors",
  );
  const startOAuth = useAtomCommand(
    pluginsEnvironment.startConnectorOAuth,
    "start MCP connector sign-in",
  );
  const waitOAuth = useAtomCommand(pluginsEnvironment.waitConnectorOAuth, {
    label: "wait for MCP connector sign-in",
    reportFailure: false,
  });
  const cancelOAuth = useAtomCommand(
    pluginsEnvironment.cancelConnectorOAuth,
    "cancel MCP connector sign-in",
  );
  const completeOAuth = useAtomCommand(
    pluginsEnvironment.completeConnectorOAuth,
    "complete MCP connector sign-in",
  );
  const disconnectOAuth = useAtomCommand(
    pluginsEnvironment.disconnectConnectorOAuth,
    "disconnect MCP connector sign-in",
  );
  const discoverLocalConnectors = useAtomCommand(
    pluginsEnvironment.discoverLocalConnectors,
    "scan local CLI MCP configs",
  );
  const importLocalConnectors = useAtomCommand(
    pluginsEnvironment.importLocalConnectors,
    "import local CLI MCP servers",
  );
  const atomRegistry = useContext(RegistryContext);
  const searchRegistryConnectors = useAtomCommand(pluginsEnvironment.searchRegistryConnectors, {
    label: "search MCP marketplace",
    reportFailure: false,
  });

  const [connectorDialogOpen, setConnectorDialogOpen] = useState(false);
  const [editingConnectorId, setEditingConnectorId] = useState<McpConnectorId | null>(null);
  const [editingConnectorEnabled, setEditingConnectorEnabled] = useState(true);
  const [updatingIsolation, setUpdatingIsolation] = useState(false);

  const [localImportDialogOpen, setLocalImportDialogOpen] = useState(false);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [localCandidates, setLocalCandidates] = useState<
    ReadonlyArray<DiscoveredLocalMcpConnector>
  >([]);
  const [selectedLocalKeys, setSelectedLocalKeys] = useState<ReadonlyArray<string>>([]);
  const [localImportEnabled, setLocalImportEnabled] = useState(true);
  const [localImportOverwrite, setLocalImportOverwrite] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);
  const [connId, setConnId] = useState("");
  const [connName, setConnName] = useState("");
  const [connDesc, setConnDesc] = useState("");
  const [connCatalogId, setConnCatalogId] = useState<string | undefined>(undefined);
  const [connIconUrl, setConnIconUrl] = useState<string | undefined>(undefined);
  const [connDarkIconUrl, setConnDarkIconUrl] = useState<string | undefined>(undefined);
  const [connDocsUrl, setConnDocsUrl] = useState<string | undefined>(undefined);
  const [activeRegistryEntry, setActiveRegistryEntry] = useState<McpRegistryServerEntry | null>(
    null,
  );
  const [registryOptionIndex, setRegistryOptionIndex] = useState(0);
  const [urlVariableValues, setUrlVariableValues] = useState<Record<string, string>>({});
  const [registryHeaderValues, setRegistryHeaderValues] = useState<Record<string, string>>({});
  const [registryEnvValues, setRegistryEnvValues] = useState<Record<string, string>>({});
  const [connTransportKind, setConnTransportKind] = useState<"http" | "stdio">("http");
  const [connUrl, setConnUrl] = useState("");
  const [connAuthMode, setConnAuthMode] = useState<McpConnectorAuthMode>("oauth");
  const [connBearerToken, setConnBearerToken] = useState("");
  const [connBearerKeep, setConnBearerKeep] = useState(false);
  const [connHeadersText, setConnHeadersText] = useState("");
  const [connOAuthClientId, setConnOAuthClientId] = useState("");
  const [connOAuthScopes, setConnOAuthScopes] = useState("");
  const [connCommand, setConnCommand] = useState("");
  const [connArgsText, setConnArgsText] = useState("");
  const [connCwd, setConnCwd] = useState("");
  const [connEnvText, setConnEnvText] = useState("");
  const [savingConnector, setSavingConnector] = useState(false);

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
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryLoadingMore, setRegistryLoadingMore] = useState(false);
  const [registryHasFetched, setRegistryHasFetched] = useState(false);
  const registryRequestIdRef = useRef(0);

  const [inspectConnector, setInspectConnector] = useState<McpConnectorView | null>(null);
  const [oauthDialog, setOauthDialog] = useState<ActiveOAuthDialogState | null>(null);
  const [startingOAuthId, setStartingOAuthId] = useState<McpConnectorId | null>(null);
  const [cancellingOAuth, setCancellingOAuth] = useState(false);
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false);
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState("");
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const activeDeviceFlowRef = useRef<{
    readonly connectorId: McpConnectorId;
    readonly flowId: string;
  } | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const reportCommandError = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const description = thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? undefined;
    toastManager.add({
      type: "error",
      title,
      ...(description ? { description } : {}),
    });
  };

  const clearCopiedDeviceCode = () => {
    if (copyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedDeviceCode(false);
  };

  const handleCopyDeviceCode = async (userCode: string, notify = true) => {
    try {
      await navigator.clipboard?.writeText(userCode);
      clearCopiedDeviceCode();
      setCopiedDeviceCode(true);
      if (typeof window !== "undefined") {
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedDeviceCode(false);
        }, 2000);
      }
      return true;
    } catch {
      if (notify) {
        toastManager.add({
          type: "error",
          title: gt("Could not copy code"),
          description: gt("Select the code and copy it manually."),
        });
      }
      return false;
    }
  };

  const connectors = connectorsQuery.data?.connectors ?? [];
  const catalog = connectorsQuery.data?.catalog ?? [];

  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const queryCharCount = unicodeCharLength(trimmedQuery);
  const officialNeedsMoreChars =
    marketplaceSource === "official" &&
    queryCharCount > 0 &&
    queryCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS;
  const officialAwaitingQuery = marketplaceSource === "official" && queryCharCount === 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages debounced timer for remote MCP registry query and clears it on unmount
  useEffect(() => {
    if (!environmentId) return;
    if (marketplaceSource === "official" && queryCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS) {
      return;
    }
    const requestId = ++registryRequestIdRef.current;
    const delayMs = trimmedQuery.length === 0 ? 0 : 300;
    const timer = window.setTimeout(() => {
      setRegistryLoading(true);
      setRegistryError(null);
      void runAtomCommand(
        atomRegistry,
        pluginsEnvironment.searchRegistryConnectors,
        {
          environmentId,
          input: {
            source: marketplaceSource,
            ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
            transport: transportFilter,
            limit: REGISTRY_PAGE_LIMIT,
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
          setRegistryError(null);
        } else {
          setRegistryEntries([]);
          setRegistryNextCursor(undefined);
          setRegistryTotalCount(undefined);
          setRegistryWarning(undefined);
          setRegistryStale(false);
          setRegistryError(
            marketplaceSource === "github" ? "github_unavailable" : "official_unavailable",
          );
        }
      });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    atomRegistry,
    environmentId,
    marketplaceSource,
    transportFilter,
    trimmedQuery,
    queryCharCount,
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
    setRegistryError(null);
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
    setRegistryError(null);
    setRegistryLoading(false);
    setRegistryHasFetched(false);
  };

  const handleRefreshMarketplace = async () => {
    if (!environmentId || registryLoading) return;
    if (marketplaceSource === "official" && queryCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS) {
      return;
    }
    const requestId = ++registryRequestIdRef.current;
    setRegistryLoading(true);
    setRegistryError(null);
    const result = await searchRegistryConnectors({
      environmentId,
      input: {
        source: marketplaceSource,
        ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
        transport: transportFilter,
        limit: REGISTRY_PAGE_LIMIT,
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
      setRegistryError(null);
    } else {
      setRegistryEntries([]);
      setRegistryNextCursor(undefined);
      setRegistryTotalCount(undefined);
      setRegistryWarning(undefined);
      setRegistryStale(false);
      setRegistryError(
        marketplaceSource === "github" ? "github_unavailable" : "official_unavailable",
      );
    }
  };

  const handleLoadMoreRegistry = async () => {
    if (!environmentId || !registryNextCursor || registryLoadingMore || registryLoading) return;
    const requestId = registryRequestIdRef.current;
    setRegistryLoadingMore(true);
    const result = await searchRegistryConnectors({
      environmentId,
      input: {
        source: marketplaceSource,
        ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
        transport: transportFilter,
        cursor: registryNextCursor,
        limit: REGISTRY_PAGE_LIMIT,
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
      toastManager.add({
        type: "error",
        title: gt("Could not load more MCP servers"),
      });
    }
  };

  const filteredConnectors = connectors.filter((c) => {
    if (!normalizedQuery) return true;
    return `${c.name} ${c.id} ${c.description ?? ""} ${c.pluginId ?? ""} ${c.registryServerName ?? ""} ${c.tools.map((t) => t.name).join(" ")}`
      .toLowerCase()
      .includes(normalizedQuery);
  });
  const filteredCatalog =
    marketplaceSource === "github" && transportFilter !== "local"
      ? catalog.filter((entry) => {
          if (!normalizedQuery) return true;
          return `${entry.name} ${entry.id} ${entry.description} ${entry.category}`
            .toLowerCase()
            .includes(normalizedQuery);
        })
      : [];
  const shouldExpandAllBuiltin =
    showAllBuiltin || normalizedQuery.length > 0 || registryError !== null;
  const visibleBuiltinCatalog = shouldExpandAllBuiltin
    ? filteredCatalog
    : filteredCatalog.slice(0, COLLAPSED_BUILTIN_COUNT);
  const dedupedRegistryEntries =
    marketplaceSource === "github"
      ? dedupeRegistryAgainstCatalog(registryEntries, visibleBuiltinCatalog)
      : registryEntries;

  const activeRegistryOption =
    activeRegistryEntry !== null
      ? (activeRegistryEntry.installOptions[registryOptionIndex] ??
        activeRegistryEntry.installOptions[0] ??
        null)
      : null;

  const applyRegistryInstallOption = (entry: McpRegistryServerEntry, optionIndex: number) => {
    const option = entry.installOptions[optionIndex] ?? entry.installOptions[0];
    if (!option) return;
    setRegistryOptionIndex(optionIndex);
    if (option.kind === "http") {
      const nextVars = initialFieldValues(option.urlVariables);
      setConnTransportKind("http");
      setUrlVariableValues(nextVars);
      setConnUrl(
        option.urlVariables.length > 0
          ? expandUrlTemplate(option.urlTemplate, nextVars).url
          : option.urlTemplate,
      );
      setConnAuthMode(option.suggestedAuthMode);
      setConnBearerToken("");
      setConnBearerKeep(false);
      setRegistryHeaderValues(initialFieldValues(option.headers));
      setConnHeadersText("");
      setConnOAuthClientId("");
      setConnOAuthScopes("");
      setConnCommand("");
      setConnArgsText("");
      setConnCwd("");
      setRegistryEnvValues({});
      setConnEnvText("");
    } else {
      setConnTransportKind("stdio");
      setConnCommand(option.command);
      setConnArgsText(formatArgsLine(option.args));
      setConnCwd("");
      setRegistryEnvValues(initialFieldValues(option.envVars));
      setConnEnvText("");
      setUrlVariableValues({});
      setRegistryHeaderValues({});
      setConnUrl("");
      setConnAuthMode("none");
      setConnBearerToken("");
      setConnBearerKeep(false);
      setConnHeadersText("");
      setConnOAuthClientId("");
      setConnOAuthScopes("");
    }
  };

  const openRegistryConnectorDialog = (entry: McpRegistryServerEntry) => {
    setEditingConnectorId(null);
    setEditingConnectorEnabled(true);
    setActiveRegistryEntry(entry);
    setConnId(suggestRegistryConnectorId(entry));
    setConnName(entry.title);
    setConnDesc(entry.description);
    setConnCatalogId(undefined);
    setConnIconUrl(entry.iconUrl);
    setConnDarkIconUrl(entry.darkIconUrl);
    setConnDocsUrl(primaryRegistryDocsUrl(entry));
    applyRegistryInstallOption(entry, 0);
    setConnectorDialogOpen(true);
  };

  const refreshAllViews = () => {
    connectorsQuery.refresh();
    onDataChanged?.();
  };

  const openNewConnectorDialog = (prefill?: McpConnectorCatalogEntry) => {
    setEditingConnectorId(null);
    setEditingConnectorEnabled(true);
    setActiveRegistryEntry(null);
    setRegistryOptionIndex(0);
    setUrlVariableValues({});
    setRegistryHeaderValues({});
    setRegistryEnvValues({});
    setConnId(prefill?.id ?? "");
    setConnName(prefill?.name ?? "");
    setConnDesc(prefill?.description ?? "");
    setConnCatalogId(prefill?.id);
    setConnIconUrl(prefill?.iconUrl);
    setConnDarkIconUrl(prefill?.darkIconUrl);
    setConnDocsUrl(prefill?.docsUrl);
    setConnTransportKind("http");
    setConnUrl(prefill?.url ?? "");
    setConnAuthMode(prefill?.defaultAuthMode ?? "oauth");
    setConnBearerToken("");
    setConnBearerKeep(false);
    setConnHeadersText("");
    setConnOAuthClientId("");
    setConnOAuthScopes(prefill?.defaultScopes?.join(" ") ?? "");
    setConnCommand("");
    setConnArgsText("");
    setConnCwd("");
    setConnEnvText("");
    setConnectorDialogOpen(true);
  };

  const openEditConnectorDialog = (connector: McpConnectorView) => {
    setEditingConnectorId(connector.id);
    setEditingConnectorEnabled(connector.enabled);
    setActiveRegistryEntry(null);
    setRegistryOptionIndex(0);
    setUrlVariableValues({});
    setRegistryHeaderValues({});
    setRegistryEnvValues({});
    setConnId(connector.id);
    setConnName(connector.name);
    setConnDesc(connector.description ?? "");
    setConnCatalogId(connector.catalogId);
    setConnIconUrl(connector.iconUrl);
    setConnDarkIconUrl(connector.darkIconUrl);
    setConnDocsUrl(connector.docsUrl);
    if (connector.transport.kind === "http") {
      setConnTransportKind("http");
      setConnUrl(connector.transport.url);
      setConnAuthMode(connector.transport.authMode);
      setConnBearerToken("");
      setConnBearerKeep(connector.transport.bearerConfigured);
      setConnHeadersText(formatKeyValueLines(connector.transport.headers));
      setConnOAuthClientId(connector.transport.oauth?.clientId ?? "");
      setConnOAuthScopes(connector.transport.oauth?.scopes?.join(" ") ?? "");
      setConnCommand("");
      setConnArgsText("");
      setConnCwd("");
      setConnEnvText("");
    } else {
      setConnTransportKind("stdio");
      setConnCommand(connector.transport.command);
      setConnArgsText(formatArgsLine(connector.transport.args));
      setConnCwd(connector.transport.cwd ?? "");
      setConnEnvText(formatKeyValueLines(connector.transport.env));
      setConnUrl("");
      setConnAuthMode("none");
      setConnBearerToken("");
      setConnBearerKeep(false);
      setConnHeadersText("");
      setConnOAuthClientId("");
      setConnOAuthScopes("");
    }
    setConnectorDialogOpen(true);
  };

  const activeHttpOption = activeRegistryOption?.kind === "http" ? activeRegistryOption : null;
  const activeStdioOption = activeRegistryOption?.kind === "stdio" ? activeRegistryOption : null;

  const computedExpandedUrl =
    activeHttpOption && activeHttpOption.urlVariables.length > 0
      ? expandUrlTemplate(activeHttpOption.urlTemplate, urlVariableValues)
      : { url: connUrl.trim(), missingVariables: [] as ReadonlyArray<string> };
  const resolvedDialogUrl =
    activeHttpOption && activeHttpOption.urlVariables.length > 0
      ? computedExpandedUrl.url
      : connUrl.trim();
  const splitRegistryHeaders = activeHttpOption
    ? splitFieldValues(activeHttpOption.headers, registryHeaderValues)
    : { plain: {}, secrets: {}, missingRequired: [] as ReadonlyArray<string> };
  const splitRegistryEnv = activeStdioOption
    ? splitFieldValues(activeStdioOption.envVars, registryEnvValues)
    : { plain: {}, secrets: {}, missingRequired: [] as ReadonlyArray<string> };
  const missingBearerToken =
    connTransportKind === "http" &&
    connAuthMode === "bearer" &&
    activeHttpOption?.bearerRequired === true &&
    !connBearerKeep &&
    stripBearerPrefix(connBearerToken).length === 0;
  const missingDialogFields =
    connTransportKind === "http"
      ? [
          ...computedExpandedUrl.missingVariables,
          ...(missingBearerToken ? ["Bearer token"] : []),
          ...splitRegistryHeaders.missingRequired,
        ]
      : [...splitRegistryEnv.missingRequired];
  const hasBlockingUnresolvedUrl =
    connTransportKind === "http" && hasUnresolvedTemplateVariable(resolvedDialogUrl);
  const canSubmitConnectorDialog =
    !savingConnector && missingDialogFields.length === 0 && !hasBlockingUnresolvedUrl;

  const handleSaveConnector = async () => {
    if (!environmentId || savingConnector) return;
    const resolvedId = (editingConnectorId ??
      slugifyConnectorId(connId || connName, 48)) as McpConnectorId;
    if (!resolvedId) {
      toastManager.add({ type: "error", title: gt("Enter a connector name or ID") });
      return;
    }
    const displayName = connName.trim() || resolvedId;
    let transport: McpConnectorUpsertInput["transport"];
    if (connTransportKind === "http") {
      if (!resolvedDialogUrl) {
        toastManager.add({ type: "error", title: gt("Enter a remote MCP server URL") });
        return;
      }
      if (hasUnresolvedTemplateVariable(resolvedDialogUrl)) {
        toastManager.add({
          type: "error",
          title: gt("Fill in all URL template variables before saving"),
        });
        return;
      }
      if (missingBearerToken || splitRegistryHeaders.missingRequired.length > 0) {
        toastManager.add({
          type: "error",
          title: gt("Fill in all required credentials and headers"),
        });
        return;
      }
      const scopes = connOAuthScopes
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const oauthConfig =
        connAuthMode === "oauth" && (connOAuthClientId.trim() || scopes.length > 0)
          ? {
              ...(connOAuthClientId.trim() ? { clientId: connOAuthClientId.trim() } : {}),
              ...(scopes.length > 0 ? { scopes } : {}),
            }
          : undefined;
      const mergedHeaders = {
        ...splitRegistryHeaders.plain,
        ...parseKeyValueLines(connHeadersText),
      };
      const cleanedBearer = stripBearerPrefix(connBearerToken);
      const hasSecretHeaders = Object.keys(splitRegistryHeaders.secrets).length > 0;
      transport = {
        kind: "http",
        url: resolvedDialogUrl,
        authMode: connAuthMode,
        headers: mergedHeaders,
        ...(hasSecretHeaders ? { secretHeaders: splitRegistryHeaders.secrets } : {}),
        ...(connAuthMode === "bearer"
          ? {
              bearerToken:
                cleanedBearer.length > 0
                  ? { kind: "literal", value: cleanedBearer }
                  : connBearerKeep
                    ? { kind: "keep" }
                    : undefined,
            }
          : {}),
        ...(oauthConfig !== undefined ? { oauth: oauthConfig } : {}),
      };
    } else {
      if (!connCommand.trim()) {
        toastManager.add({ type: "error", title: gt("Enter a local MCP executable command") });
        return;
      }
      if (splitRegistryEnv.missingRequired.length > 0) {
        toastManager.add({
          type: "error",
          title: gt("Fill in all required environment variables"),
        });
        return;
      }
      const mergedEnv = {
        ...splitRegistryEnv.plain,
        ...parseKeyValueLines(connEnvText),
      };
      const hasSecretEnv = Object.keys(splitRegistryEnv.secrets).length > 0;
      transport = {
        kind: "stdio",
        command: connCommand.trim(),
        args: parseArgsLine(connArgsText),
        ...(connCwd.trim() ? { cwd: connCwd.trim() } : {}),
        env: mergedEnv,
        ...(hasSecretEnv ? { secretEnv: splitRegistryEnv.secrets } : {}),
      };
    }

    setSavingConnector(true);
    const result = await upsertConnector({
      environmentId,
      input: {
        id: resolvedId,
        name: displayName,
        ...(connDesc.trim() ? { description: connDesc.trim() } : {}),
        ...(connIconUrl ? { iconUrl: connIconUrl } : {}),
        ...(connDarkIconUrl ? { darkIconUrl: connDarkIconUrl } : {}),
        ...(activeRegistryEntry
          ? {
              source: "registry" as const,
              registrySource: activeRegistryEntry.source,
              registryServerName: activeRegistryEntry.serverName,
              registryVersion: activeRegistryEntry.version,
            }
          : connCatalogId
            ? { catalogId: connCatalogId, source: "catalog" as const }
            : {}),
        ...(connDocsUrl ? { docsUrl: connDocsUrl } : {}),
        enabled: editingConnectorId !== null ? editingConnectorEnabled : true,
        transport,
      },
    });
    setSavingConnector(false);
    if (result._tag === "Success") {
      setConnectorDialogOpen(false);
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Saved connector {name}", { name: result.value.name }),
        description:
          result.value.status === "auth_required"
            ? gt("Sign in with OAuth to activate its tools across all assistants.")
            : result.value.status === "connected"
              ? gt("Connected ({count} tools available via T3 MCP Hub).", {
                  count: result.value.toolCount,
                })
              : result.value.errorMessage,
      });
    } else {
      reportCommandError(gt("Could not save connector {name}", { name: displayName }), result);
    }
  };

  const handleToggleConnector = async (connector: McpConnectorView, enabled: boolean) => {
    if (!environmentId) return;
    const result = await setConnectorEnabled({
      environmentId,
      input: { id: connector.id, enabled },
    });
    if (result._tag === "Success") {
      refreshAllViews();
    } else {
      reportCommandError(gt("Could not update {name}", { name: connector.name }), result);
    }
  };

  const handleDeleteConnector = async (connector: McpConnectorView) => {
    if (!environmentId) return;
    const confirmed =
      (await requestConfirmDialog(
        gt(
          "Remove MCP connector {name}? Its stored credentials and OAuth tokens will be deleted.",
          {
            name: connector.name,
          },
        ),
      )) ??
      window.confirm(
        gt(
          "Remove MCP connector {name}? Its stored credentials and OAuth tokens will be deleted.",
          {
            name: connector.name,
          },
        ),
      );
    if (!confirmed) return;
    const result = await deleteConnector({
      environmentId,
      input: { id: connector.id },
    });
    if (result._tag === "Success") {
      if (inspectConnector?.id === connector.id) setInspectConnector(null);
      if (activeDeviceFlowRef.current?.connectorId === connector.id) {
        activeDeviceFlowRef.current = null;
      }
      setOauthDialog((current) => (current?.connector.id === connector.id ? null : current));
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Removed {name}", { name: connector.name }),
      });
    } else {
      reportCommandError(gt("Could not remove {name}", { name: connector.name }), result);
    }
  };

  const handleStartOAuth = async (connector: McpConnectorView) => {
    if (!environmentId || startingOAuthId !== null) return;
    const callbackOrigin =
      typeof window !== "undefined" &&
      (window.location.protocol === "http:" || window.location.protocol === "https:")
        ? window.location.origin
        : undefined;
    setStartingOAuthId(connector.id);
    const result = await startOAuth({
      environmentId,
      input: {
        id: connector.id,
        ...(callbackOrigin ? { callbackOrigin } : {}),
      },
    });
    setStartingOAuthId(null);
    if (result._tag !== "Success") {
      reportCommandError(
        gt("Could not start sign-in for {name}", { name: connector.name }),
        result,
      );
      return;
    }

    const started = result.value;
    clearCopiedDeviceCode();
    if (started.kind === "authorization_code") {
      activeDeviceFlowRef.current = null;
      window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");
      setOauthDialog({
        kind: "authorization_code",
        connector,
        authorizationUrl: started.authorizationUrl,
      });
      setOauthCallbackUrl("");
      toastManager.add({
        type: "info",
        title: gt("Continue sign-in in your browser"),
        description: gt(
          "After approving access, return here and refresh, or paste the callback URL if connecting remotely.",
        ),
      });
      return;
    }

    const flowToken = { connectorId: connector.id, flowId: started.flowId };
    activeDeviceFlowRef.current = flowToken;
    setCancellingOAuth(false);
    setOauthDialog({
      kind: "device_code",
      connector,
      flowId: started.flowId,
      authorizationUrl: started.authorizationUrl,
      verificationUri: started.verificationUri,
      userCode: started.userCode,
      waiting: true,
    });
    const copied = await handleCopyDeviceCode(started.userCode, false);
    toastManager.add({
      type: "info",
      title: gt("Enter code {code} to sign in", { code: started.userCode }),
      description: copied
        ? gt("The code has been copied. Open the sign-in page in your browser to approve access.")
        : gt("Open the sign-in page in your browser and enter the code to approve access."),
    });
    window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");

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
      setOauthDialog((current) =>
        current?.kind === "device_code" && current.flowId === started.flowId ? null : current,
      );
      refreshAllViews();
      if (waited.value.status === "connected") {
        toastManager.add({
          type: "success",
          title: gt("Connected {name}", { name: waited.value.name }),
          description: gt("{count} tools available via AnyWork MCP Hub.", {
            count: waited.value.toolCount,
          }),
        });
      } else {
        toastManager.add({
          type: "warning",
          title: gt("Signed in to {name}, but connection failed", { name: waited.value.name }),
          ...(waited.value.errorMessage ? { description: waited.value.errorMessage } : {}),
        });
      }
      return;
    }

    if (isAtomCommandInterrupted(waited)) return;
    const errorMessage =
      thrownErrorMessage(squashAtomCommandFailure(waited), messages) ??
      gt("Device authorization did not complete.");
    setOauthDialog((current) =>
      current?.kind === "device_code" && current.flowId === started.flowId
        ? { ...current, waiting: false, errorMessage }
        : current,
    );
    toastManager.add({
      type: "error",
      title: gt("Sign-in failed for {name}", { name: connector.name }),
      description: errorMessage,
    });
  };

  const handleCancelDeviceOAuth = async () => {
    if (!environmentId || oauthDialog?.kind !== "device_code" || cancellingOAuth) return;
    const { connector, flowId } = oauthDialog;
    activeDeviceFlowRef.current = null;
    setCancellingOAuth(true);
    const result = await cancelOAuth({
      environmentId,
      input: { id: connector.id, flowId },
    });
    setCancellingOAuth(false);
    clearCopiedDeviceCode();
    setOauthDialog(null);
    if (result._tag === "Failure") {
      reportCommandError(
        gt("Could not cancel sign-in for {name}", { name: connector.name }),
        result,
      );
    }
  };

  const handleCompleteOAuth = async () => {
    if (
      !environmentId ||
      oauthDialog?.kind !== "authorization_code" ||
      !oauthCallbackUrl.trim() ||
      completingOAuth
    ) {
      return;
    }
    const targetConnector = oauthDialog.connector;
    setCompletingOAuth(true);
    const result = await completeOAuth({
      environmentId,
      input: {
        id: targetConnector.id,
        callbackUrl: oauthCallbackUrl.trim(),
      },
    });
    setCompletingOAuth(false);
    if (result._tag === "Success") {
      setOauthDialog(null);
      setOauthCallbackUrl("");
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Connected {name}", { name: result.value.name }),
      });
    } else {
      reportCommandError(
        gt("Could not complete sign-in for {name}", { name: targetConnector.name }),
        result,
      );
    }
  };

  const handleDisconnectOAuth = async (connector: McpConnectorView) => {
    if (!environmentId) return;
    const result = await disconnectOAuth({
      environmentId,
      input: { id: connector.id },
    });
    if (result._tag === "Success") {
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Signed out of {name}", { name: connector.name }),
      });
    } else {
      reportCommandError(gt("Could not sign out of {name}", { name: connector.name }), result);
    }
  };

  const handleRefreshAll = async () => {
    if (!environmentId || refreshingAll) return;
    setRefreshingAll(true);
    const result = await refreshConnectors({ environmentId, input: {} });
    setRefreshingAll(false);
    if (result._tag === "Success") {
      refreshAllViews();
    } else {
      reportCommandError(gt("Could not refresh connectors"), result);
    }
  };

  const handleToggleIsolateProviderMcp = async (enabled: boolean) => {
    if (!environmentId || !canUpdateSettings || updatingIsolation) return;
    setUpdatingIsolation(true);
    const result = await updateServerSettings({
      environmentId,
      input: { patch: { isolateProviderMcpServers: enabled } },
    });
    setUpdatingIsolation(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: enabled
          ? gt("Provider-native MCP servers isolated")
          : gt("Provider-native MCP servers allowed"),
      });
    } else {
      reportCommandError(gt("Could not update MCP isolation setting"), result);
    }
  };

  const handleOpenLocalImportDialog = async () => {
    if (!environmentId || !canManage) return;
    setLocalImportDialogOpen(true);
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
      reportCommandError(gt("Could not scan local CLI MCP configs"), result);
    }
  };

  useImperativeHandle(actionsRef, () => ({
    openAddCustom: () => openNewConnectorDialog(),
    openLocalImport: () => void handleOpenLocalImportDialog(),
  }));

  const toggleLocalSelection = (key: string) => {
    setSelectedLocalKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  };

  const handleImportLocal = async () => {
    if (!environmentId || importingLocal) return;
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
    setImportingLocal(true);
    const result = await importLocalConnectors({
      environmentId,
      input: {
        items,
        spaceRoots,
        enabled: localImportEnabled,
        overwrite: localImportOverwrite,
      },
    });
    setImportingLocal(false);
    if (result._tag === "Success") {
      setLocalImportDialogOpen(false);
      refreshAllViews();
      const importedCount = result.value.imported.length;
      const skippedCount = result.value.skipped.length;
      const authRequiredCount = result.value.imported.filter(
        (c) => c.status === "auth_required",
      ).length;
      toastManager.add({
        type: importedCount > 0 ? "success" : "info",
        title:
          importedCount > 0
            ? gt("Imported {count} MCP connectors", { count: importedCount })
            : gt("No new connectors imported"),
        description:
          authRequiredCount > 0
            ? gt("{count} imported connectors need OAuth sign-in.", { count: authRequiredCount })
            : skippedCount > 0
              ? gt("{count} skipped (already configured or unavailable).", { count: skippedCount })
              : undefined,
      });
    } else {
      reportCommandError(gt("Could not import local MCP connectors"), result);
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

  const statusMeta = (status: McpConnectorView["status"]) => {
    switch (status) {
      case "connected":
        return { dot: "bg-success", label: gt("Connected") };
      case "connecting":
        return { dot: "bg-warning", label: gt("Connecting") };
      case "auth_required":
        return { dot: "bg-warning", label: gt("Sign-in required") };
      case "error":
        return { dot: "bg-destructive", label: gt("Error") };
      case "disabled":
        return { dot: "bg-muted-foreground/45", label: gt("Disabled") };
      default:
        return { dot: "bg-muted-foreground/45", label: gt("Disconnected") };
    }
  };

  const categoryLabels: Record<McpConnectorCatalogEntry["category"], string> = {
    productivity: gt("Productivity"),
    engineering: gt("Engineering"),
    design: gt("Design"),
    commerce: gt("Commerce"),
    data: gt("Data"),
  };

  const trustTierMeta = (
    tier: McpRegistryTrustTier,
  ): { readonly label: string; readonly variant: "secondary" | "info" | "outline" } => {
    switch (tier) {
      case "github_curated":
        return { label: gt("GitHub"), variant: "secondary" };
      case "domain_verified":
        return { label: gt("Domain verified"), variant: "info" };
      case "community_namespace":
        return { label: gt("Community"), variant: "outline" };
    }
  };

  const registrySourceLabel = (source: McpRegistrySource): string =>
    source === "github" ? gt("GitHub MCP Registry") : gt("Official MCP Registry");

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

  const installOptionKey = (option: McpRegistryInstallOption): string =>
    option.kind === "http"
      ? `http:${option.transportType}:${option.urlTemplate}`
      : `stdio:${option.registryType}:${option.packageIdentifier}:${option.packageVersion ?? ""}`;

  const showRegistrySecurityWarning =
    activeRegistryEntry !== null &&
    (activeRegistryEntry.trustTier === "community_namespace" || connTransportKind === "stdio");

  return (
    <div data-testid="customize-connectors-panel" className="flex flex-col gap-9">
      <Dialog open={connectorDialogOpen} onOpenChange={setConnectorDialogOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <div className="flex items-center gap-3">
              {connIconUrl || connDarkIconUrl || activeRegistryEntry ? (
                <ConnectorIcon
                  iconUrl={connIconUrl}
                  darkIconUrl={connDarkIconUrl}
                  transportKind={connTransportKind}
                  size="sm"
                />
              ) : null}
              <div className="min-w-0">
                <DialogTitle>
                  {editingConnectorId ? (
                    <T>Configure MCP connector</T>
                  ) : activeRegistryEntry ? (
                    gt("Review and add {name}", { name: activeRegistryEntry.title })
                  ) : (
                    <T>Add MCP connector</T>
                  )}
                </DialogTitle>
                <DialogDescription>
                  {activeRegistryEntry ? (
                    activeRegistryEntry.description || (
                      <T>Verify source metadata and credentials before enabling this connector.</T>
                    )
                  ) : (
                    <T>
                      Connect once in AnyWork and share its tools and interactive MCP Apps across
                      every assistant automatically.
                    </T>
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3.5">
              {activeRegistryEntry ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2 text-xs">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge variant={trustTierMeta(activeRegistryEntry.trustTier).variant} size="sm">
                      {trustTierMeta(activeRegistryEntry.trustTier).label}
                    </Badge>
                    <code className="truncate font-mono text-2xs text-foreground">
                      {activeRegistryEntry.serverName}
                    </code>
                    <span className="text-2xs text-muted-foreground">
                      {gt("v{version}", { version: activeRegistryEntry.version })}
                    </span>
                  </div>
                  {activeRegistryEntry.repositoryUrl ? (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      render={
                        <a
                          href={activeRegistryEntry.repositoryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        />
                      }
                    >
                      <ExternalLinkIcon className="size-3" aria-hidden />
                      <T>Source</T>
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {showRegistrySecurityWarning ? (
                <Alert variant="warning">
                  <AlertTriangleIcon className="size-4" aria-hidden />
                  <AlertDescription>
                    {connTransportKind === "stdio" &&
                    activeRegistryEntry?.trustTier === "community_namespace" ? (
                      <T>
                        Community registry listings verify namespace ownership only and are not code
                        audited. This local command will run on the host machine. Review the command
                        and arguments before saving.
                      </T>
                    ) : connTransportKind === "stdio" ? (
                      <T>
                        This local stdio connector runs a subprocess on the host machine. Review the
                        pinned package, command, and arguments before saving.
                      </T>
                    ) : (
                      <T>
                        Official MCP Registry listings verify namespace ownership only and are not
                        code audited. Review the server URL and credentials before connecting.
                      </T>
                    )}
                  </AlertDescription>
                </Alert>
              ) : null}

              {activeRegistryEntry && activeRegistryEntry.installOptions.length > 1 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">
                    <T>Install method</T>
                  </span>
                  <ToggleGroup
                    value={[String(registryOptionIndex)]}
                    onValueChange={(next) => {
                      const rawIndex = next[0];
                      if (rawIndex === undefined) return;
                      const parsed = Number(rawIndex);
                      if (Number.isInteger(parsed) && parsed >= 0) {
                        applyRegistryInstallOption(activeRegistryEntry, parsed);
                      }
                    }}
                  >
                    {activeRegistryEntry.installOptions.map((option, index) => (
                      <Toggle key={installOptionKey(option)} value={String(index)}>
                        {installOptionLabel(option)}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
              ) : !editingConnectorId && !activeRegistryEntry ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">
                    <T>Transport</T>
                  </span>
                  <ToggleGroup
                    value={[connTransportKind]}
                    onValueChange={(next) => {
                      const first = next[0];
                      if (first === "http" || first === "stdio") setConnTransportKind(first);
                    }}
                  >
                    <Toggle value="http">
                      <T>Remote HTTP (MCP)</T>
                    </Toggle>
                    <Toggle value="stdio">
                      <T>Local command (stdio)</T>
                    </Toggle>
                  </ToggleGroup>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Name</T>
                  </label>
                  <Input
                    size="sm"
                    value={connName}
                    onChange={(event) => setConnName(event.target.value)}
                    placeholder={gt("e.g. Notion")}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Connector ID</T>
                  </label>
                  <Input
                    size="sm"
                    disabled={editingConnectorId !== null}
                    value={editingConnectorId ?? (connId || slugifyConnectorId(connName, 48))}
                    onChange={(event) => setConnId(event.target.value)}
                    placeholder={gt("e.g. notion")}
                  />
                </div>
              </div>

              {connTransportKind === "http" ? (
                <>
                  {activeHttpOption && activeHttpOption.urlVariables.length > 0 ? (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-border/55 bg-card/50 p-3">
                      <span className="text-xs font-medium text-foreground">
                        <T>URL parameters</T>
                      </span>
                      {activeHttpOption.urlVariables.map((field) => (
                        <div key={field.name} className="flex flex-col gap-1">
                          <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                            <code className="font-mono text-2xs">{`{${field.name}}`}</code>
                            <Badge variant="outline" size="sm">
                              <T>Required</T>
                            </Badge>
                          </label>
                          <Input
                            size="sm"
                            type={field.isSecret ? "password" : "text"}
                            value={urlVariableValues[field.name] ?? ""}
                            onChange={(event) => {
                              const nextValues = {
                                ...urlVariableValues,
                                [field.name]: event.target.value,
                              };
                              setUrlVariableValues(nextValues);
                              setConnUrl(
                                expandUrlTemplate(activeHttpOption.urlTemplate, nextValues).url,
                              );
                            }}
                            placeholder={field.defaultValue || field.name}
                          />
                          {field.description ? (
                            <p className="text-2xs text-muted-foreground">{field.description}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Server URL</T>
                    </label>
                    <Input
                      size="sm"
                      readOnly={Boolean(
                        activeHttpOption && activeHttpOption.urlVariables.length > 0,
                      )}
                      value={resolvedDialogUrl}
                      onChange={(event) => setConnUrl(event.target.value)}
                      placeholder="https://mcp.example.com/mcp"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Authentication</T>
                    </label>
                    <Select
                      value={connAuthMode}
                      onValueChange={(value) => {
                        if (
                          value === "oauth" ||
                          value === "bearer" ||
                          value === "headers" ||
                          value === "none"
                        ) {
                          setConnAuthMode(value);
                        }
                      }}
                    >
                      <SelectTrigger size="sm">
                        <SelectValue>
                          {connAuthMode === "oauth"
                            ? gt("OAuth 2.1 (browser sign-in)")
                            : connAuthMode === "bearer"
                              ? gt("Bearer token")
                              : connAuthMode === "headers"
                                ? gt("Custom headers")
                                : gt("No authentication")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="oauth">{gt("OAuth 2.1 (browser sign-in)")}</SelectItem>
                        <SelectItem value="bearer">{gt("Bearer token")}</SelectItem>
                        <SelectItem value="headers">{gt("Custom headers")}</SelectItem>
                        <SelectItem value="none">{gt("No authentication")}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>

                  {connAuthMode === "bearer" ? (
                    <div className="flex flex-col gap-1.5">
                      <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <LockIcon className="size-3 text-muted-foreground" aria-hidden />
                        <T>Bearer token</T>
                        {activeHttpOption?.bearerRequired ? (
                          <Badge variant="outline" size="sm">
                            <T>Required</T>
                          </Badge>
                        ) : null}
                      </label>
                      <Input
                        size="sm"
                        type="password"
                        value={connBearerToken}
                        onChange={(event) => setConnBearerToken(event.target.value)}
                        placeholder={
                          connBearerKeep
                            ? gt("Saved securely. Leave blank to keep existing token")
                            : activeHttpOption?.bearerRequired === false
                              ? gt("Optional API token (stored securely)")
                              : gt("Paste API token (stored securely)")
                        }
                      />
                      {activeHttpOption?.bearerDescription ? (
                        <p className="text-2xs text-muted-foreground">
                          {activeHttpOption.bearerDescription}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {connAuthMode === "oauth" ? (
                    <div className="flex flex-col gap-2">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                          <label className="text-xs font-medium text-foreground">
                            <T>OAuth Client ID (optional)</T>
                          </label>
                          <Input
                            size="sm"
                            value={connOAuthClientId}
                            onChange={(event) => setConnOAuthClientId(event.target.value)}
                            placeholder={gt("Auto-register via DCR")}
                          />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <label className="text-xs font-medium text-foreground">
                            <T>Scopes (optional)</T>
                          </label>
                          <Input
                            size="sm"
                            value={connOAuthScopes}
                            onChange={(event) => setConnOAuthScopes(event.target.value)}
                            placeholder={gt("e.g. read write")}
                          />
                        </div>
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        <T>
                          Leave blank when the server supports Dynamic Client Registration. For
                          servers using Device Flow without DCR (such as GitHub), enter a Client ID
                          with Device Flow enabled.
                        </T>
                      </p>
                    </div>
                  ) : null}

                  {activeHttpOption && activeHttpOption.headers.length > 0 ? (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-border/55 bg-card/50 p-3">
                      <span className="text-xs font-medium text-foreground">
                        <T>Declared HTTP headers</T>
                      </span>
                      {activeHttpOption.headers.map((field) => (
                        <div key={field.name} className="flex flex-col gap-1">
                          <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                            {field.isSecret ? (
                              <LockIcon className="size-3 text-muted-foreground" aria-hidden />
                            ) : null}
                            <code className="font-mono text-2xs">{field.name}</code>
                            {field.isRequired ? (
                              <Badge variant="outline" size="sm">
                                <T>Required</T>
                              </Badge>
                            ) : null}
                            {field.isSecret ? (
                              <Badge variant="secondary" size="sm">
                                <T>Secret</T>
                              </Badge>
                            ) : null}
                          </label>
                          <Input
                            size="sm"
                            type={field.isSecret ? "password" : "text"}
                            value={registryHeaderValues[field.name] ?? ""}
                            onChange={(event) =>
                              setRegistryHeaderValues((current) => ({
                                ...current,
                                [field.name]: event.target.value,
                              }))
                            }
                            placeholder={
                              field.isSecret
                                ? gt("Stored securely outside connectors.json")
                                : (field.defaultValue ?? field.name)
                            }
                          />
                          {field.description ? (
                            <p className="text-2xs text-muted-foreground">{field.description}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Extra HTTP headers (optional, Key=Value per line)</T>
                    </label>
                    <Textarea
                      rows={2}
                      value={connHeadersText}
                      onChange={(event) => setConnHeadersText(event.target.value)}
                      placeholder={gt("Key=Value (e.g. X-Workspace-Id=acme)")}
                    />
                  </div>
                </>
              ) : (
                <>
                  {activeStdioOption ? (
                    <div className="flex flex-col gap-1 rounded-xl border border-border/55 bg-muted/40 px-3 py-2">
                      <span className="text-2xs font-medium text-muted-foreground">
                        <T>Command preview</T>
                      </span>
                      <code className="break-all font-mono text-xs text-foreground">
                        {formatCommandPreview(connCommand.trim(), parseArgsLine(connArgsText))}
                      </code>
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Executable command</T>
                    </label>
                    <Input
                      size="sm"
                      value={connCommand}
                      onChange={(event) => setConnCommand(event.target.value)}
                      placeholder="npx"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Arguments</T>
                    </label>
                    <Input
                      size="sm"
                      value={connArgsText}
                      onChange={(event) => setConnArgsText(event.target.value)}
                      placeholder="-y @modelcontextprotocol/server-filesystem /path/to/dir"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Working directory (optional absolute path)</T>
                    </label>
                    <Input
                      size="sm"
                      value={connCwd}
                      onChange={(event) => setConnCwd(event.target.value)}
                      placeholder="/Users/you/workspace"
                    />
                  </div>
                  {activeStdioOption && activeStdioOption.envVars.length > 0 ? (
                    <div className="flex flex-col gap-2.5 rounded-xl border border-border/55 bg-card/50 p-3">
                      <span className="text-xs font-medium text-foreground">
                        <T>Declared environment variables</T>
                      </span>
                      {activeStdioOption.envVars.map((field) => (
                        <div key={field.name} className="flex flex-col gap-1">
                          <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                            {field.isSecret ? (
                              <LockIcon className="size-3 text-muted-foreground" aria-hidden />
                            ) : null}
                            <code className="font-mono text-2xs">{field.name}</code>
                            {field.isRequired ? (
                              <Badge variant="outline" size="sm">
                                <T>Required</T>
                              </Badge>
                            ) : null}
                            {field.isSecret ? (
                              <Badge variant="secondary" size="sm">
                                <T>Secret</T>
                              </Badge>
                            ) : null}
                          </label>
                          <Input
                            size="sm"
                            type={field.isSecret ? "password" : "text"}
                            value={registryEnvValues[field.name] ?? ""}
                            onChange={(event) =>
                              setRegistryEnvValues((current) => ({
                                ...current,
                                [field.name]: event.target.value,
                              }))
                            }
                            placeholder={
                              field.isSecret
                                ? gt("Stored securely outside connectors.json")
                                : (field.defaultValue ?? field.name)
                            }
                          />
                          {field.description ? (
                            <p className="text-2xs text-muted-foreground">{field.description}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Environment variables (optional, KEY=VALUE per line)</T>
                    </label>
                    <Textarea
                      rows={2}
                      value={connEnvText}
                      onChange={(event) => setConnEnvText(event.target.value)}
                      placeholder={gt("KEY=VALUE (e.g. API_KEY=...)")}
                    />
                  </div>
                </>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConnectorDialogOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button disabled={!canSubmitConnectorDialog} onClick={() => void handleSaveConnector()}>
              {savingConnector ? (
                <T>Connecting…</T>
              ) : activeRegistryEntry ? (
                <T>Confirm & add</T>
              ) : (
                <T>Save connector</T>
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog
        open={inspectConnector !== null}
        onOpenChange={(open) => {
          if (!open) setInspectConnector(null);
        }}
      >
        <DialogPopup className="max-w-lg">
          {inspectConnector ? (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <ConnectorIcon
                    iconUrl={inspectConnector.iconUrl}
                    darkIconUrl={inspectConnector.darkIconUrl}
                    transportKind={inspectConnector.transport.kind}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <DialogTitle>{inspectConnector.name}</DialogTitle>
                    <DialogDescription>
                      {inspectConnector.description ??
                        (inspectConnector.transport.kind === "http"
                          ? inspectConnector.transport.url
                          : `${inspectConnector.transport.command} ${inspectConnector.transport.args.join(" ")}`)}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-3">
                  {inspectConnector.registryServerName ? (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/55 bg-card/70 px-3 py-2 text-2xs text-muted-foreground">
                      <span>
                        {inspectConnector.registrySource
                          ? registrySourceLabel(inspectConnector.registrySource)
                          : gt("MCP Registry")}
                      </span>
                      <span aria-hidden>·</span>
                      <code className="truncate font-mono text-foreground">
                        {inspectConnector.registryServerName}
                      </code>
                      {inspectConnector.registryVersion ? (
                        <>
                          <span aria-hidden>·</span>
                          <span>
                            {gt("v{version}", { version: inspectConnector.registryVersion })}
                          </span>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {inspectConnector.errorMessage ? (
                    <Alert variant="error">
                      <AlertDescription>{inspectConnector.errorMessage}</AlertDescription>
                    </Alert>
                  ) : null}
                  {inspectConnector.pluginId ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-border/55 bg-card/70 px-3 py-2">
                      <span className="text-xs text-muted-foreground">
                        {gt("Imported from package {name}", { name: inspectConnector.pluginId })}
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          const pkgId = inspectConnector.pluginId;
                          setInspectConnector(null);
                          if (pkgId) onOpenPackage(pkgId);
                        }}
                      >
                        <PackageIcon className="size-3.5" aria-hidden />
                        <T>Manage package</T>
                      </Button>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {gt("{count} discovered tools", { count: inspectConnector.toolCount })}
                    </span>
                    {inspectConnector.uiAppCount > 0 ? (
                      <Badge variant="info" size="sm">
                        <AppWindowIcon className="size-3" aria-hidden />
                        {gt("{count} MCP Apps", { count: inspectConnector.uiAppCount })}
                      </Badge>
                    ) : null}
                  </div>
                  {inspectConnector.tools.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      <T>No tools discovered yet. Sign in or refresh this connector.</T>
                    </p>
                  ) : (
                    <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
                      {inspectConnector.tools.map((tool) => (
                        <div
                          key={tool.proxyToolName}
                          className="rounded-xl border border-border/55 bg-card/70 px-3 py-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <code className="truncate font-mono text-xs text-foreground">
                              {tool.name}
                            </code>
                            <div className="flex shrink-0 items-center gap-1">
                              {tool.hasUiApp ? (
                                <Badge variant="info" size="sm">
                                  <T>UI App</T>
                                </Badge>
                              ) : null}
                              {tool.readOnly ? (
                                <Badge variant="secondary" size="sm">
                                  <T>Read-only</T>
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                          {tool.description ? (
                            <p className="mt-1 line-clamp-2 text-2xs text-muted-foreground">
                              {tool.description}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button variant="outline" onClick={() => setInspectConnector(null)}>
                  <T>Close</T>
                </Button>
                {canManage ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const target = inspectConnector;
                      setInspectConnector(null);
                      openEditConnectorDialog(target);
                    }}
                  >
                    <Settings2Icon className="size-3.5" aria-hidden />
                    <T>Configure</T>
                  </Button>
                ) : null}
              </DialogFooter>
            </>
          ) : null}
        </DialogPopup>
      </Dialog>

      <Dialog
        open={oauthDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            clearCopiedDeviceCode();
            setOauthDialog(null);
          }
        }}
      >
        <DialogPopup className="max-w-md">
          {oauthDialog?.kind === "device_code" ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {gt("Sign in to {name}", { name: oauthDialog.connector.name })}
                </DialogTitle>
                <DialogDescription>
                  <T>
                    Enter this one-time code in your browser to approve access. The server finishes
                    signing in automatically even if you close this dialog.
                  </T>
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/75 px-3.5 py-3">
                    <code className="select-all font-mono text-lg font-semibold tracking-widest text-foreground">
                      {oauthDialog.userCode}
                    </code>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => void handleCopyDeviceCode(oauthDialog.userCode)}
                    >
                      {copiedDeviceCode ? (
                        <>
                          <CheckIcon className="size-3.5" aria-hidden />
                          <T>Copied</T>
                        </>
                      ) : (
                        <>
                          <CopyIcon className="size-3.5" aria-hidden />
                          <T>Copy code</T>
                        </>
                      )}
                    </Button>
                  </div>
                  <p className="truncate font-mono text-2xs text-muted-foreground">
                    {oauthDialog.verificationUri}
                  </p>
                  {oauthDialog.errorMessage ? (
                    <Alert variant="error">
                      <AlertTriangleIcon className="size-4" aria-hidden />
                      <AlertDescription>{oauthDialog.errorMessage}</AlertDescription>
                    </Alert>
                  ) : oauthDialog.waiting ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
                      <span>
                        <T>Waiting for browser approval…</T>
                      </span>
                    </div>
                  ) : null}
                </div>
              </DialogPanel>
              <DialogFooter>
                {oauthDialog.waiting ? (
                  <Button
                    variant="outline"
                    disabled={cancellingOAuth}
                    onClick={() => void handleCancelDeviceOAuth()}
                  >
                    {cancellingOAuth ? <T>Cancelling…</T> : <T>Cancel sign-in</T>}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => {
                      clearCopiedDeviceCode();
                      setOauthDialog(null);
                    }}
                  >
                    <T>Close</T>
                  </Button>
                )}
                {oauthDialog.errorMessage ? (
                  <Button
                    disabled={startingOAuthId !== null}
                    onClick={() => void handleStartOAuth(oauthDialog.connector)}
                  >
                    <KeyRoundIcon className="size-3.5" aria-hidden />
                    <T>Try again</T>
                  </Button>
                ) : (
                  <Button
                    render={
                      <a
                        href={oauthDialog.authorizationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    <ExternalLinkIcon className="size-3.5" aria-hidden />
                    <T>Open sign-in page</T>
                  </Button>
                )}
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>
                  {oauthDialog
                    ? gt("Finish signing in to {name}", { name: oauthDialog.connector.name })
                    : gt("Finish OAuth sign-in")}
                </DialogTitle>
                <DialogDescription>
                  <T>
                    On this computer, sign-in completes automatically after you approve in the
                    browser. If connecting remotely and the redirect could not reach this server,
                    paste the final callback URL below.
                  </T>
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-2.5">
                  {oauthDialog ? (
                    <div>
                      <Button
                        size="xs"
                        variant="outline"
                        render={
                          <a
                            href={oauthDialog.authorizationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          />
                        }
                      >
                        <ExternalLinkIcon className="size-3.5" aria-hidden />
                        <T>Open sign-in page</T>
                      </Button>
                    </div>
                  ) : null}
                  <Input
                    size="sm"
                    value={oauthCallbackUrl}
                    onChange={(event) => setOauthCallbackUrl(event.target.value)}
                    placeholder="http://127.0.0.1:3774/oauth/mcp-connector/callback?code=...&state=..."
                  />
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => {
                    setOauthDialog(null);
                    refreshAllViews();
                  }}
                >
                  <T>Done / Refresh</T>
                </Button>
                <Button
                  disabled={completingOAuth || !oauthCallbackUrl.trim()}
                  onClick={() => void handleCompleteOAuth()}
                >
                  {completingOAuth ? <T>Completing…</T> : <T>Complete sign-in</T>}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogPopup>
      </Dialog>

      <Dialog open={localImportDialogOpen} onOpenChange={setLocalImportDialogOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Import MCP servers from local CLIs</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Read-only scan of your local Codex and Claude Code MCP configurations. Secrets stay
                on the server and are stored securely in AnyWork.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {scanningLocal ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  <T>Scanning local Codex and Claude Code configurations…</T>
                </p>
              ) : localCandidates.length === 0 ? (
                <Empty size="compact">
                  <EmptyMedia variant="icon">
                    <PlugIcon />
                  </EmptyMedia>
                  <EmptyHeader className="max-w-md">
                    <EmptyTitle>
                      <T>No local MCP servers found</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>
                        Checked ~/.codex/config.toml, ~/.claude.json, and workspace .mcp.json files.
                      </T>
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <>
                  <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
                    {localCandidates.map((item) => {
                      const key = localConnectorSelectionKey(item);
                      const checked = selectedLocalKeys.includes(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => toggleLocalSelection(key)}
                          className="flex w-full cursor-pointer items-start gap-2.5 rounded-xl border border-border/55 bg-card/70 px-3 py-2.5 text-left outline-none transition-colors hover:border-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <div className="pt-0.5">
                            <CheckboxMark checked={checked} />
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-foreground">
                                {item.name}
                              </span>
                              <Badge variant="secondary" size="sm">
                                {localSourceLabel(item.source)}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {item.transportKind === "http" ? "HTTP" : "stdio"}
                              </Badge>
                              {item.secretCount > 0 ? (
                                <Badge variant="info" size="sm">
                                  <T>Credentials</T>
                                </Badge>
                              ) : null}
                              {item.alreadyConfigured ? (
                                <Badge variant="warning" size="sm">
                                  <T>Already added</T>
                                </Badge>
                              ) : null}
                            </div>
                            <p className="truncate font-mono text-2xs text-muted-foreground">
                              {item.summary}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3 py-2.5">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">
                        <T>Enable imported connectors immediately</T>
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        <T>Leave off to review imported servers before connecting them.</T>
                      </p>
                    </div>
                    <Switch
                      size="sm"
                      checked={localImportEnabled}
                      onCheckedChange={setLocalImportEnabled}
                    />
                  </div>

                  {localCandidates.some(
                    (item) =>
                      item.alreadyConfigured &&
                      selectedLocalKeys.includes(localConnectorSelectionKey(item)),
                  ) ? (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-border/55 bg-card/70 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          <T>Overwrite already added connectors</T>
                        </div>
                        <p className="text-2xs text-muted-foreground">
                          <T>Replace existing AnyWork connector entries with the same ID.</T>
                        </p>
                      </div>
                      <Switch
                        size="sm"
                        checked={localImportOverwrite}
                        onCheckedChange={setLocalImportOverwrite}
                      />
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLocalImportDialogOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              disabled={importingLocal || scanningLocal || selectedLocalKeys.length === 0}
              onClick={() => void handleImportLocal()}
            >
              {importingLocal ? (
                <T>Importing…</T>
              ) : (
                gt("Import ({count})", { count: selectedLocalKeys.length })
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <WorkSection
        title={<T>Connected MCP Hub connectors</T>}
        surface="plain"
        headerAction={
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={!canManage || refreshingAll}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCwIcon
              className={cn("size-3.5", refreshingAll && "animate-spin")}
              aria-hidden
            />
            <T>Refresh</T>
          </Button>
        }
      >
        <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card/75 px-3.5 py-3 shadow-xs/5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-card text-foreground/80">
              <ShieldCheckIcon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 space-y-0.5">
              <div className="text-sm font-medium text-foreground">
                <T>Use AnyWork MCP Hub exclusively</T>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Disable local Codex, Claude Code, Cursor, and fx MCP configs (plus hosted
                  Codex/Claude connectors) so sessions only use connectors enabled here.
                </T>
              </p>
            </div>
          </div>
          <Switch
            size="sm"
            checked={isolateProviderMcpServers}
            disabled={!canUpdateSettings || updatingIsolation}
            onCheckedChange={(checked) => void handleToggleIsolateProviderMcp(checked)}
          />
        </div>
        {filteredConnectors.length === 0 ? (
          <div className="border-t border-border/50 pt-4">
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <PlugIcon />
              </EmptyMedia>
              <EmptyHeader className="max-w-md">
                <EmptyTitle>
                  <T>No MCP connectors configured yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Add an official remote connector below or register a custom HTTP/stdio MCP
                    server. Connected tools become available across Claude, Codex, OpenCode, Cursor,
                    and all other assistants through T3 MCP Hub.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border/50 pt-3 md:grid-cols-2">
            {filteredConnectors.map((connector) => {
              const status = statusMeta(connector.status);
              const isOAuth =
                connector.transport.kind === "http" && connector.transport.authMode === "oauth";
              const oauthConnected = connector.oauthState?.connected === true;
              const needsOAuthSignIn =
                isOAuth &&
                (!oauthConnected ||
                  connector.status === "auth_required" ||
                  connector.status === "error");
              return (
                <div
                  key={connector.id}
                  className="flex min-w-0 items-center gap-3 rounded-2xl border border-border/60 bg-card/75 px-3.5 py-3 shadow-xs/5 transition-colors hover:border-border/80"
                >
                  <button
                    type="button"
                    onClick={() => setInspectConnector(connector)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <ConnectorIcon
                      iconUrl={connector.iconUrl}
                      darkIconUrl={connector.darkIconUrl}
                      transportKind={connector.transport.kind}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {connector.name}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                          <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
                          {status.label}
                        </span>
                        {connector.pluginId ? (
                          <Badge variant="secondary" size="sm">
                            {connector.pluginId}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {connector.errorMessage
                          ? connector.errorMessage
                          : connector.toolCount > 0
                            ? connector.uiAppCount > 0
                              ? gt("{tools} tools · {apps} UI apps", {
                                  tools: connector.toolCount,
                                  apps: connector.uiAppCount,
                                })
                              : gt("{tools} tools", { tools: connector.toolCount })
                            : (connector.description ??
                              (connector.transport.kind === "http"
                                ? connector.transport.url
                                : connector.transport.command))}
                      </p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {connector.pluginId ? (
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Manage owning package")}
                        onClick={() => onOpenPackage(connector.pluginId!)}
                      >
                        <PackageIcon className="size-3.5" aria-hidden />
                      </Button>
                    ) : null}
                    {canManage && needsOAuthSignIn ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={startingOAuthId !== null}
                        onClick={() => void handleStartOAuth(connector)}
                      >
                        {startingOAuthId === connector.id ? (
                          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
                        ) : (
                          <KeyRoundIcon className="size-3.5" aria-hidden />
                        )}
                        {startingOAuthId === connector.id ? (
                          <T>Starting…</T>
                        ) : oauthConnected || connector.oauthState?.expired ? (
                          <T>Reconnect</T>
                        ) : (
                          <T>Sign in</T>
                        )}
                      </Button>
                    ) : null}
                    {canManage && isOAuth && oauthConnected ? (
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Sign out")}
                        onClick={() => void handleDisconnectOAuth(connector)}
                      >
                        <UnplugIcon className="size-3.5" aria-hidden />
                      </Button>
                    ) : null}
                    {canManage ? (
                      <>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt("Configure connector")}
                          onClick={() => openEditConnectorDialog(connector)}
                        >
                          <Settings2Icon className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost-destructive"
                          aria-label={gt("Remove connector")}
                          onClick={() => void handleDeleteConnector(connector)}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                        </Button>
                        <Switch
                          size="sm"
                          checked={connector.enabled}
                          onCheckedChange={(checked) =>
                            void handleToggleConnector(connector, checked)
                          }
                        />
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </WorkSection>

      <WorkSection
        title={<T>MCP marketplace</T>}
        surface="plain"
        headerAction={
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={
              !environmentId ||
              registryLoading ||
              (marketplaceSource === "official" &&
                queryCharCount < OFFICIAL_REGISTRY_MIN_QUERY_CHARS)
            }
            onClick={() => void handleRefreshMarketplace()}
          >
            <RefreshCwIcon
              className={cn("size-3.5", registryLoading && "animate-spin")}
              aria-hidden
            />
            <T>Refresh</T>
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <ToggleGroup
              value={[marketplaceSource]}
              onValueChange={(next) => {
                const first = next[0];
                if (first === "github" || first === "official") {
                  handleSelectMarketplaceSource(first);
                }
              }}
            >
              <Toggle value="github">
                <T>Featured</T>
              </Toggle>
              <Toggle value="official">
                <T>Community</T>
              </Toggle>
            </ToggleGroup>

            <ToggleGroup
              value={[transportFilter]}
              onValueChange={(next) => {
                const first = next[0];
                if (first === "all" || first === "remote" || first === "local") {
                  handleSelectTransportFilter(first);
                }
              }}
            >
              <Toggle value="all">
                <T>All</T>
              </Toggle>
              <Toggle value="remote">
                <T>Remote</T>
              </Toggle>
              <Toggle value="local">
                <T>Local</T>
              </Toggle>
            </ToggleGroup>
          </div>

          {marketplaceSource === "github" && registryStale && registryWarning ? (
            <Alert variant="warning">
              <AlertTriangleIcon className="size-4" aria-hidden />
              <AlertDescription>
                {registryWarning === "rate_limited" ? (
                  <T>
                    GitHub MCP Registry rate limit reached. Showing cached results and built-in
                    official connectors.
                  </T>
                ) : (
                  <T>
                    GitHub MCP Registry is temporarily unreachable. Showing cached results and
                    built-in official connectors.
                  </T>
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {marketplaceSource === "github" && registryError ? (
            <Alert variant="info">
              <GlobeIcon className="size-4" aria-hidden />
              <AlertDescription>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <T>
                      Could not load online GitHub MCP Registry. Built-in official remote connectors
                      remain available offline.
                    </T>
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void handleRefreshMarketplace()}
                  >
                    <T>Retry</T>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          {marketplaceSource === "github" && visibleBuiltinCatalog.length > 0 ? (
            <div className="flex flex-col gap-2 border-t border-border/50 pt-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {gt("Built-in official ({count})", { count: filteredCatalog.length })}
                </span>
                {normalizedQuery.length === 0 &&
                registryError === null &&
                filteredCatalog.length > COLLAPSED_BUILTIN_COUNT ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => setShowAllBuiltin((current) => !current)}
                  >
                    {showAllBuiltin ? (
                      <>
                        <ChevronUpIcon className="size-3.5" aria-hidden />
                        <T>Show fewer</T>
                      </>
                    ) : (
                      <>
                        <ChevronDownIcon className="size-3.5" aria-hidden />
                        {gt("Show all {count}", { count: filteredCatalog.length })}
                      </>
                    )}
                  </Button>
                ) : null}
              </div>
              <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
                {visibleBuiltinCatalog.map((entry) => {
                  const configuredConnector = matchInstalledCatalogConnector(entry, connectors);
                  return (
                    <div
                      key={entry.id}
                      className="flex min-w-0 items-center gap-3.5 rounded-2xl px-3 py-3 transition-colors hover:bg-accent/45"
                    >
                      <ConnectorIcon
                        iconUrl={entry.iconUrl}
                        darkIconUrl={entry.darkIconUrl}
                        transportKind="http"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {entry.name}
                          </span>
                          <Badge variant="secondary" size="sm">
                            {categoryLabels[entry.category]}
                          </Badge>
                          {entry.supportsMcpApps ? (
                            <Badge variant="info" size="sm">
                              <T>MCP Apps</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {entry.description}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt("Open documentation")}
                          render={
                            <a href={entry.docsUrl} target="_blank" rel="noopener noreferrer" />
                          }
                        >
                          <ExternalLinkIcon className="size-3.5" aria-hidden />
                        </Button>
                        {configuredConnector ? (
                          <Button
                            size="sm"
                            variant="ghost-muted"
                            onClick={() => setInspectConnector(configuredConnector)}
                          >
                            <CheckIcon className="size-3.5 text-success" aria-hidden />
                            {gt("Added")}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canManage}
                            onClick={() => openNewConnectorDialog(entry)}
                          >
                            <PlusIcon className="size-3.5" aria-hidden />
                            <T>Add</T>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {officialAwaitingQuery ? (
            <div className="border-t border-border/50 pt-4">
              <Empty size="compact">
                <EmptyMedia variant="icon">
                  <SearchIcon />
                </EmptyMedia>
                <EmptyHeader className="max-w-md">
                  <EmptyTitle>
                    <T>Search the Official MCP Registry</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>
                      Browse tens of thousands of community-published MCP servers (latest versions
                      only). Type at least 3 characters in the search bar above to query.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
                {onQueryChange ? (
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                    {COMMUNITY_SUGGESTIONS.map((term) => (
                      <Button
                        key={term}
                        size="xs"
                        variant="outline"
                        onClick={() => onQueryChange(term)}
                      >
                        {term}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </Empty>
            </div>
          ) : officialNeedsMoreChars ? (
            <div className="border-t border-border/50 pt-4">
              <Empty size="compact">
                <EmptyMedia variant="icon">
                  <SearchIcon />
                </EmptyMedia>
                <EmptyHeader className="max-w-md">
                  <EmptyTitle>
                    <T>Keep typing to search</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Enter at least 3 characters to search the Official MCP Registry.</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : marketplaceSource === "official" && registryError ? (
            <Alert variant="error">
              <AlertTriangleIcon className="size-4" aria-hidden />
              <AlertDescription>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <T>Could not query the Official MCP Registry. Check your network and retry.</T>
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void handleRefreshMarketplace()}
                  >
                    <T>Retry</T>
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : marketplaceSource === "github" && registryError !== null ? null : (
            <div className="flex flex-col gap-2 border-t border-border/50 pt-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {marketplaceSource === "github"
                    ? registryTotalCount !== undefined
                      ? gt("GitHub MCP Registry ({count} servers · sorted by stars)", {
                          count: registryTotalCount,
                        })
                      : gt("GitHub MCP Registry")
                    : gt("Official MCP Registry results")}
                </span>
                {registryLoading ? (
                  <span className="text-2xs text-muted-foreground">
                    <T>Loading…</T>
                  </span>
                ) : null}
              </div>

              {dedupedRegistryEntries.length > 0 ? (
                <>
                  <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
                    {dedupedRegistryEntries.map((entry) => {
                      const configuredConnector = matchInstalledRegistryConnector(
                        entry,
                        connectors,
                      );
                      const docsUrl = primaryRegistryDocsUrl(entry);
                      const tier = trustTierMeta(entry.trustTier);
                      const primaryKind = entry.hasRemote ? "http" : "stdio";
                      return (
                        <div
                          key={`${entry.source}:${entry.serverName}`}
                          className="flex min-w-0 items-center gap-3.5 rounded-2xl px-3 py-3 transition-colors hover:bg-accent/45"
                        >
                          <ConnectorIcon
                            iconUrl={entry.iconUrl}
                            darkIconUrl={entry.darkIconUrl}
                            transportKind={primaryKind}
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-medium text-foreground">
                                {entry.title}
                              </span>
                              <Badge variant={tier.variant} size="sm">
                                {tier.label}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {entry.hasRemote && entry.hasLocal ? (
                                  <T>Remote · Local</T>
                                ) : entry.hasRemote ? (
                                  <T>Remote</T>
                                ) : (
                                  <T>Local</T>
                                )}
                              </Badge>
                              {entry.stargazerCount !== undefined && entry.stargazerCount > 0 ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground tabular-nums">
                                  <StarIcon className="size-3" aria-hidden />
                                  {formatCompactStarCount(entry.stargazerCount)}
                                </span>
                              ) : null}
                            </div>
                            <p className="line-clamp-1 text-xs text-muted-foreground">
                              {entry.description || entry.serverName}
                            </p>
                            <p className="truncate font-mono text-2xs text-muted-foreground/75">
                              {gt("{name} · v{version}", {
                                name: entry.serverName,
                                version: entry.version,
                              })}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {docsUrl ? (
                              <Button
                                size="icon-sm"
                                variant="ghost-muted"
                                aria-label={gt("Open documentation")}
                                render={
                                  <a href={docsUrl} target="_blank" rel="noopener noreferrer" />
                                }
                              >
                                <ExternalLinkIcon className="size-3.5" aria-hidden />
                              </Button>
                            ) : null}
                            {configuredConnector ? (
                              <Button
                                size="sm"
                                variant="ghost-muted"
                                onClick={() => setInspectConnector(configuredConnector)}
                              >
                                <CheckIcon className="size-3.5 text-success" aria-hidden />
                                {gt("Added")}
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!canManage}
                                onClick={() => openRegistryConnectorDialog(entry)}
                              >
                                <PlusIcon className="size-3.5" aria-hidden />
                                <T>Add</T>
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {registryNextCursor ? (
                    <div className="flex items-center justify-center pt-3">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={registryLoadingMore || registryLoading}
                        onClick={() => void handleLoadMoreRegistry()}
                      >
                        {registryLoadingMore ? (
                          <T>Loading more…</T>
                        ) : registryTotalCount !== undefined ? (
                          gt("Load more ({shown} / {total})", {
                            shown: registryEntries.length,
                            total: registryTotalCount,
                          })
                        ) : (
                          <T>Load more</T>
                        )}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : registryHasFetched && !registryLoading && visibleBuiltinCatalog.length === 0 ? (
                <Empty size="compact">
                  <EmptyMedia variant="icon">
                    <PlugIcon />
                  </EmptyMedia>
                  <EmptyHeader className="max-w-md">
                    <EmptyTitle>
                      <T>No matching MCP servers</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      {marketplaceSource === "github" ? (
                        <T>
                          No featured connectors matched your search. Try searching the broader
                          Official MCP Registry or add a custom server.
                        </T>
                      ) : (
                        <T>
                          No servers in the Official MCP Registry matched your keyword and transport
                          filter.
                        </T>
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                  {marketplaceSource === "github" &&
                  queryCharCount >= OFFICIAL_REGISTRY_MIN_QUERY_CHARS ? (
                    <div className="mt-3">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleSelectMarketplaceSource("official")}
                      >
                        <SearchIcon className="size-3.5" aria-hidden />
                        {gt('Search "{query}" in Community Registry', { query: trimmedQuery })}
                      </Button>
                    </div>
                  ) : null}
                </Empty>
              ) : null}
            </div>
          )}
        </div>
      </WorkSection>
    </div>
  );
}
