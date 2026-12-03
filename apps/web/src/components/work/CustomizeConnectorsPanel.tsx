import { useAtomValue } from "@effect/atom-react";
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
  type PluginId,
  type ServerSettings,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  AppWindowIcon,
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  PackageIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  Settings2Icon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";
import { useImperativeHandle, useState, type RefObject } from "react";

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
import type { CustomizeSpaceOption } from "./CustomizePackagesDialog";
import { WorkSection } from "./WorkPageChrome";

export interface CustomizeConnectorsPanelHandle {
  readonly openAddCustom: () => void;
  readonly openLocalImport: () => void;
}

interface CustomizeConnectorsPanelProps {
  readonly environmentId: EnvironmentId | null;
  readonly spaces: ReadonlyArray<CustomizeSpaceOption>;
  readonly query: string;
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

function slugifyId(raw: string, maxLen: number): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, maxLen);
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
  actionsRef,
  onOpenPackage,
  onDataChanged,
}: CustomizeConnectorsPanelProps) {
  const gt = useGT();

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
  const [connDocsUrl, setConnDocsUrl] = useState<string | undefined>(undefined);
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

  const [inspectConnector, setInspectConnector] = useState<McpConnectorView | null>(null);
  const [oauthDialogConnector, setOauthDialogConnector] = useState<McpConnectorView | null>(null);
  const [oauthCallbackUrl, setOauthCallbackUrl] = useState("");
  const [completingOAuth, setCompletingOAuth] = useState(false);
  const [refreshingAll, setRefreshingAll] = useState(false);

  const connectors = connectorsQuery.data?.connectors ?? [];
  const catalog = connectorsQuery.data?.catalog ?? [];
  const connectorsById = new Map<string, McpConnectorView>(connectors.map((c) => [c.id, c]));

  const normalizedQuery = query.trim().toLowerCase();
  const filteredConnectors = connectors.filter((c) => {
    if (!normalizedQuery) return true;
    return `${c.name} ${c.id} ${c.description ?? ""} ${c.pluginId ?? ""} ${c.tools.map((t) => t.name).join(" ")}`
      .toLowerCase()
      .includes(normalizedQuery);
  });
  const filteredCatalog = catalog.filter((entry) => {
    if (!normalizedQuery) return true;
    return `${entry.name} ${entry.id} ${entry.description} ${entry.category}`
      .toLowerCase()
      .includes(normalizedQuery);
  });

  const refreshAllViews = () => {
    connectorsQuery.refresh();
    onDataChanged?.();
  };

  const openNewConnectorDialog = (prefill?: McpConnectorCatalogEntry) => {
    setEditingConnectorId(null);
    setEditingConnectorEnabled(true);
    setConnId(prefill?.id ?? "");
    setConnName(prefill?.name ?? "");
    setConnDesc(prefill?.description ?? "");
    setConnCatalogId(prefill?.id);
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
    setConnId(connector.id);
    setConnName(connector.name);
    setConnDesc(connector.description ?? "");
    setConnCatalogId(connector.catalogId);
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

  const handleSaveConnector = async () => {
    if (!environmentId || savingConnector) return;
    const resolvedId = (editingConnectorId ?? slugifyId(connId || connName, 48)) as McpConnectorId;
    if (!resolvedId) {
      toastManager.add({ type: "error", title: gt("Enter a connector name or ID") });
      return;
    }
    const displayName = connName.trim() || resolvedId;
    let transport: McpConnectorUpsertInput["transport"];
    if (connTransportKind === "http") {
      if (!connUrl.trim()) {
        toastManager.add({ type: "error", title: gt("Enter a remote MCP server URL") });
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
      transport = {
        kind: "http",
        url: connUrl.trim(),
        authMode: connAuthMode,
        headers: parseKeyValueLines(connHeadersText),
        ...(connAuthMode === "bearer"
          ? {
              bearerToken:
                connBearerToken.trim().length > 0
                  ? { kind: "literal", value: connBearerToken.trim() }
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
      transport = {
        kind: "stdio",
        command: connCommand.trim(),
        args: parseArgsLine(connArgsText),
        ...(connCwd.trim() ? { cwd: connCwd.trim() } : {}),
        env: parseKeyValueLines(connEnvText),
      };
    }

    setSavingConnector(true);
    const result = await upsertConnector({
      environmentId,
      input: {
        id: resolvedId,
        name: displayName,
        ...(connDesc.trim() ? { description: connDesc.trim() } : {}),
        ...(connCatalogId ? { catalogId: connCatalogId, source: "catalog" as const } : {}),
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
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Removed {name}", { name: connector.name }),
      });
    }
  };

  const handleStartOAuth = async (connector: McpConnectorView) => {
    if (!environmentId) return;
    const callbackOrigin =
      typeof window !== "undefined" &&
      (window.location.protocol === "http:" || window.location.protocol === "https:")
        ? window.location.origin
        : undefined;
    const result = await startOAuth({
      environmentId,
      input: {
        id: connector.id,
        ...(callbackOrigin ? { callbackOrigin } : {}),
      },
    });
    if (result._tag === "Success") {
      window.open(result.value.authorizationUrl, "_blank", "noopener,noreferrer");
      setOauthDialogConnector(connector);
      setOauthCallbackUrl("");
      toastManager.add({
        type: "info",
        title: gt("Continue sign-in in your browser"),
        description: gt(
          "After approving access, return here and refresh, or paste the callback URL if connecting remotely.",
        ),
      });
    }
  };

  const handleCompleteOAuth = async () => {
    if (!environmentId || !oauthDialogConnector || !oauthCallbackUrl.trim() || completingOAuth) {
      return;
    }
    setCompletingOAuth(true);
    const result = await completeOAuth({
      environmentId,
      input: {
        id: oauthDialogConnector.id,
        callbackUrl: oauthCallbackUrl.trim(),
      },
    });
    setCompletingOAuth(false);
    if (result._tag === "Success") {
      setOauthDialogConnector(null);
      setOauthCallbackUrl("");
      refreshAllViews();
      toastManager.add({
        type: "success",
        title: gt("Connected {name}", { name: result.value.name }),
      });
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
    }
  };

  const handleRefreshAll = async () => {
    if (!environmentId || refreshingAll) return;
    setRefreshingAll(true);
    const result = await refreshConnectors({ environmentId, input: {} });
    setRefreshingAll(false);
    if (result._tag === "Success") {
      refreshAllViews();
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

  return (
    <div data-testid="customize-connectors-panel" className="flex flex-col gap-9">
      <Dialog open={connectorDialogOpen} onOpenChange={setConnectorDialogOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingConnectorId ? <T>Configure MCP connector</T> : <T>Add MCP connector</T>}
            </DialogTitle>
            <DialogDescription>
              <T>
                Connect once in AnyWork and share its tools and interactive MCP Apps across every
                assistant automatically.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3.5">
              {!editingConnectorId ? (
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
                    value={editingConnectorId ?? (connId || slugifyId(connName, 48))}
                    onChange={(event) => setConnId(event.target.value)}
                    placeholder={gt("e.g. notion")}
                  />
                </div>
              </div>

              {connTransportKind === "http" ? (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Server URL</T>
                    </label>
                    <Input
                      size="sm"
                      value={connUrl}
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
                      <label className="text-xs font-medium text-foreground">
                        <T>Bearer token</T>
                      </label>
                      <Input
                        size="sm"
                        type="password"
                        value={connBearerToken}
                        onChange={(event) => setConnBearerToken(event.target.value)}
                        placeholder={
                          connBearerKeep
                            ? gt("Saved securely. Leave blank to keep existing token")
                            : gt("Paste API token")
                        }
                      />
                    </div>
                  ) : null}

                  {connAuthMode === "oauth" ? (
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
            <Button disabled={savingConnector} onClick={() => void handleSaveConnector()}>
              {savingConnector ? <T>Connecting…</T> : <T>Save connector</T>}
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
                <DialogTitle>{inspectConnector.name}</DialogTitle>
                <DialogDescription>
                  {inspectConnector.description ??
                    (inspectConnector.transport.kind === "http"
                      ? inspectConnector.transport.url
                      : `${inspectConnector.transport.command} ${inspectConnector.transport.args.join(" ")}`)}
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-3">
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
        open={oauthDialogConnector !== null}
        onOpenChange={(open) => {
          if (!open) setOauthDialogConnector(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {oauthDialogConnector
                ? gt("Finish signing in to {name}", { name: oauthDialogConnector.name })
                : gt("Finish OAuth sign-in")}
            </DialogTitle>
            <DialogDescription>
              <T>
                On this computer, sign-in completes automatically after you approve in the browser.
                If connecting remotely and the redirect could not reach this server, paste the final
                callback URL below.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              size="sm"
              value={oauthCallbackUrl}
              onChange={(event) => setOauthCallbackUrl(event.target.value)}
              placeholder="http://127.0.0.1:3774/oauth/mcp-connector/callback?code=...&state=..."
            />
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setOauthDialogConnector(null);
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
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-card text-foreground/80">
                      {connector.transport.kind === "stdio" ? (
                        <TerminalIcon className="size-4.5" aria-hidden />
                      ) : (
                        <PlugIcon className="size-4.5" aria-hidden />
                      )}
                    </span>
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
                        onClick={() => void handleStartOAuth(connector)}
                      >
                        <KeyRoundIcon className="size-3.5" aria-hidden />
                        {oauthConnected || connector.oauthState?.expired ? (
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

      <WorkSection title={<T>Official remote MCP catalog</T>} surface="plain">
        <div className="grid grid-cols-1 gap-x-6 gap-y-2 border-t border-border/50 pt-3 md:grid-cols-2">
          {filteredCatalog.map((entry) => {
            const configuredConnector = connectorsById.get(entry.id);
            return (
              <div
                key={entry.id}
                className="flex min-w-0 items-center gap-3.5 rounded-2xl px-3 py-3 transition-colors hover:bg-accent/45"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-card text-foreground/80">
                  <PlugIcon className="size-4.5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-1.5">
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
                  <p className="line-clamp-1 text-xs text-muted-foreground">{entry.description}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("Open documentation")}
                    render={<a href={entry.docsUrl} target="_blank" rel="noopener noreferrer" />}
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
      </WorkSection>
    </div>
  );
}
