import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SecretReference } from "./secretReference.ts";

export const MCP_CONNECTOR_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const SKILL_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const McpConnectorId = TrimmedNonEmptyString.check(
  Schema.isPattern(MCP_CONNECTOR_ID_PATTERN),
);
export type McpConnectorId = typeof McpConnectorId.Type;

export const PluginId = TrimmedNonEmptyString.check(Schema.isPattern(PLUGIN_ID_PATTERN));
export type PluginId = typeof PluginId.Type;

export const ManagedSkillSlug = TrimmedNonEmptyString.check(Schema.isPattern(SKILL_SLUG_PATTERN));
export type ManagedSkillSlug = typeof ManagedSkillSlug.Type;

export const McpConnectorAuthMode = Schema.Literals(["none", "bearer", "headers", "oauth"]);
export type McpConnectorAuthMode = typeof McpConnectorAuthMode.Type;

export const McpConnectorStatus = Schema.Literals([
  "disabled",
  "disconnected",
  "connecting",
  "connected",
  "auth_required",
  "error",
]);
export type McpConnectorStatus = typeof McpConnectorStatus.Type;

export const McpConnectorSourceKind = Schema.Literals(["custom", "catalog", "plugin", "registry"]);
export type McpConnectorSourceKind = typeof McpConnectorSourceKind.Type;

export const McpRegistrySource = Schema.Literals(["github", "official"]);
export type McpRegistrySource = typeof McpRegistrySource.Type;

export const McpRegistryTransportFilter = Schema.Literals(["all", "remote", "local"]);
export type McpRegistryTransportFilter = typeof McpRegistryTransportFilter.Type;

export const McpRegistryTrustTier = Schema.Literals([
  "github_curated",
  "domain_verified",
  "community_namespace",
]);
export type McpRegistryTrustTier = typeof McpRegistryTrustTier.Type;

export const McpRegistrySearchWarning = Schema.Literals([
  "query_too_short",
  "upstream_unavailable_using_cache",
  "rate_limited",
]);
export type McpRegistrySearchWarning = typeof McpRegistrySearchWarning.Type;

export const McpConnectorSecretValueInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("literal"),
    value: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("reference"),
    reference: SecretReference,
  }),
  Schema.Struct({
    kind: Schema.Literal("keep"),
  }),
]);
export type McpConnectorSecretValueInput = typeof McpConnectorSecretValueInput.Type;

export const McpConnectorSecretSlotView = Schema.Struct({
  key: TrimmedNonEmptyString,
  configured: Schema.Boolean,
  mode: Schema.Literals(["literal", "reference", "unset"]),
  reference: Schema.optional(SecretReference),
});
export type McpConnectorSecretSlotView = typeof McpConnectorSecretSlotView.Type;

export const McpConnectorOAuthConfig = Schema.Struct({
  clientId: Schema.optional(TrimmedNonEmptyString),
  scopes: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  authorizationServerUrl: Schema.optional(TrimmedNonEmptyString),
});
export type McpConnectorOAuthConfig = typeof McpConnectorOAuthConfig.Type;

export const McpConnectorHttpTransportView = Schema.Struct({
  kind: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  authMode: McpConnectorAuthMode,
  headers: Schema.Record(Schema.String, Schema.String),
  secretHeaderKeys: Schema.Array(McpConnectorSecretSlotView),
  bearerConfigured: Schema.Boolean,
  bearerMode: Schema.Literals(["literal", "reference", "unset"]),
  bearerReference: Schema.optional(SecretReference),
  oauth: Schema.optional(McpConnectorOAuthConfig),
});
export type McpConnectorHttpTransportView = typeof McpConnectorHttpTransportView.Type;

export const McpConnectorStdioTransportView = Schema.Struct({
  kind: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(TrimmedNonEmptyString),
  env: Schema.Record(Schema.String, Schema.String),
  secretEnvKeys: Schema.Array(McpConnectorSecretSlotView),
});
export type McpConnectorStdioTransportView = typeof McpConnectorStdioTransportView.Type;

export const McpConnectorTransportView = Schema.Union([
  McpConnectorHttpTransportView,
  McpConnectorStdioTransportView,
]);
export type McpConnectorTransportView = typeof McpConnectorTransportView.Type;

export const McpConnectorToolSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  proxyToolName: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  readOnly: Schema.optional(Schema.Boolean),
  hasUiApp: Schema.Boolean,
  uiResourceUri: Schema.optional(Schema.String),
});
export type McpConnectorToolSummary = typeof McpConnectorToolSummary.Type;

export const McpConnectorOAuthStateView = Schema.Struct({
  connected: Schema.Boolean,
  expired: Schema.optional(Schema.Boolean),
  expiresAt: Schema.optional(Schema.String),
  scopes: Schema.Array(Schema.String),
  authorizationServer: Schema.optional(Schema.String),
});
export type McpConnectorOAuthStateView = typeof McpConnectorOAuthStateView.Type;

export const McpConnectorView = Schema.Struct({
  id: McpConnectorId,
  name: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  iconSlug: Schema.optional(Schema.String),
  iconUrl: Schema.optional(TrimmedNonEmptyString),
  darkIconUrl: Schema.optional(TrimmedNonEmptyString),
  docsUrl: Schema.optional(Schema.String),
  enabled: Schema.Boolean,
  source: McpConnectorSourceKind,
  catalogId: Schema.optional(TrimmedNonEmptyString),
  registrySource: Schema.optional(McpRegistrySource),
  registryServerName: Schema.optional(TrimmedNonEmptyString),
  registryVersion: Schema.optional(TrimmedNonEmptyString),
  pluginId: Schema.optional(PluginId),
  transport: McpConnectorTransportView,
  status: McpConnectorStatus,
  errorMessage: Schema.optional(Schema.String),
  oauthState: Schema.optional(McpConnectorOAuthStateView),
  tools: Schema.Array(McpConnectorToolSummary),
  toolCount: Schema.Int,
  uiAppCount: Schema.Int,
  lastSyncedAt: Schema.optional(Schema.String),
  updatedAt: Schema.String,
});
export type McpConnectorView = typeof McpConnectorView.Type;

export const McpConnectorCatalogEntry = Schema.Struct({
  id: McpConnectorId,
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  category: Schema.Literals(["productivity", "engineering", "design", "commerce", "data"]),
  iconSlug: TrimmedNonEmptyString,
  iconUrl: Schema.optional(TrimmedNonEmptyString),
  darkIconUrl: Schema.optional(TrimmedNonEmptyString),
  url: TrimmedNonEmptyString,
  defaultAuthMode: McpConnectorAuthMode,
  defaultOAuthClientId: Schema.optional(TrimmedNonEmptyString),
  defaultScopes: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  docsUrl: TrimmedNonEmptyString,
  supportsMcpApps: Schema.Boolean,
});
export type McpConnectorCatalogEntry = typeof McpConnectorCatalogEntry.Type;

export const McpRegistryInputField = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  isRequired: Schema.Boolean,
  isSecret: Schema.Boolean,
  defaultValue: Schema.optional(Schema.String),
  valueTemplate: Schema.optional(Schema.String),
  format: Schema.optional(Schema.String),
  choices: Schema.optional(Schema.Array(Schema.String)),
});
export type McpRegistryInputField = typeof McpRegistryInputField.Type;

export const McpRegistryHttpInstallOption = Schema.Struct({
  kind: Schema.Literal("http"),
  transportType: Schema.Literals(["streamable-http", "sse"]),
  urlTemplate: TrimmedNonEmptyString,
  urlVariables: Schema.Array(McpRegistryInputField),
  headers: Schema.Array(McpRegistryInputField),
  suggestedAuthMode: McpConnectorAuthMode,
  bearerDescription: Schema.optional(Schema.String),
  bearerRequired: Schema.optional(Schema.Boolean),
});
export type McpRegistryHttpInstallOption = typeof McpRegistryHttpInstallOption.Type;

export const McpRegistryStdioInstallOption = Schema.Struct({
  kind: Schema.Literal("stdio"),
  registryType: Schema.Literals(["npm", "pypi", "oci"]),
  packageIdentifier: TrimmedNonEmptyString,
  packageVersion: Schema.optional(TrimmedNonEmptyString),
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String),
  envVars: Schema.Array(McpRegistryInputField),
});
export type McpRegistryStdioInstallOption = typeof McpRegistryStdioInstallOption.Type;

export const McpRegistryInstallOption = Schema.Union([
  McpRegistryHttpInstallOption,
  McpRegistryStdioInstallOption,
]);
export type McpRegistryInstallOption = typeof McpRegistryInstallOption.Type;

export const McpRegistryServerEntry = Schema.Struct({
  serverName: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  description: Schema.String,
  version: TrimmedNonEmptyString,
  source: McpRegistrySource,
  trustTier: McpRegistryTrustTier,
  namespace: TrimmedNonEmptyString,
  websiteUrl: Schema.optional(TrimmedNonEmptyString),
  repositoryUrl: Schema.optional(TrimmedNonEmptyString),
  iconUrl: Schema.optional(TrimmedNonEmptyString),
  darkIconUrl: Schema.optional(TrimmedNonEmptyString),
  stargazerCount: Schema.optional(Schema.Int),
  publishedAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  installOptions: Schema.Array(McpRegistryInstallOption),
  hasRemote: Schema.Boolean,
  hasLocal: Schema.Boolean,
});
export type McpRegistryServerEntry = typeof McpRegistryServerEntry.Type;

export const McpRegistrySearchInput = Schema.Struct({
  source: McpRegistrySource,
  query: Schema.optional(Schema.String),
  transport: Schema.optional(McpRegistryTransportFilter),
  cursor: Schema.optional(TrimmedNonEmptyString),
  limit: Schema.optional(Schema.Int),
  forceRefresh: Schema.optional(Schema.Boolean),
});
export type McpRegistrySearchInput = typeof McpRegistrySearchInput.Type;

export const McpRegistrySearchResult = Schema.Struct({
  source: McpRegistrySource,
  entries: Schema.Array(McpRegistryServerEntry),
  nextCursor: Schema.optional(TrimmedNonEmptyString),
  totalCount: Schema.optional(Schema.Int),
  fetchedAt: Schema.String,
  fromCache: Schema.Boolean,
  stale: Schema.optional(Schema.Boolean),
  warning: Schema.optional(McpRegistrySearchWarning),
});
export type McpRegistrySearchResult = typeof McpRegistrySearchResult.Type;

export const McpConnectorHttpTransportInput = Schema.Struct({
  kind: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  authMode: McpConnectorAuthMode,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretHeaders: Schema.optional(Schema.Record(Schema.String, McpConnectorSecretValueInput)),
  bearerToken: Schema.optional(McpConnectorSecretValueInput),
  oauth: Schema.optional(McpConnectorOAuthConfig),
});
export type McpConnectorHttpTransportInput = typeof McpConnectorHttpTransportInput.Type;

export const McpConnectorStdioTransportInput = Schema.Struct({
  kind: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.optional(Schema.Array(Schema.String)),
  cwd: Schema.optional(TrimmedNonEmptyString),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretEnv: Schema.optional(Schema.Record(Schema.String, McpConnectorSecretValueInput)),
});
export type McpConnectorStdioTransportInput = typeof McpConnectorStdioTransportInput.Type;

export const McpConnectorTransportInput = Schema.Union([
  McpConnectorHttpTransportInput,
  McpConnectorStdioTransportInput,
]);
export type McpConnectorTransportInput = typeof McpConnectorTransportInput.Type;

export const McpConnectorListInput = Schema.Struct({});
export type McpConnectorListInput = typeof McpConnectorListInput.Type;

export const McpConnectorListResult = Schema.Struct({
  connectors: Schema.Array(McpConnectorView),
  catalog: Schema.Array(McpConnectorCatalogEntry),
});
export type McpConnectorListResult = typeof McpConnectorListResult.Type;

export const McpConnectorUpsertInput = Schema.Struct({
  id: McpConnectorId,
  name: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  iconSlug: Schema.optional(Schema.String),
  iconUrl: Schema.optional(TrimmedNonEmptyString),
  darkIconUrl: Schema.optional(TrimmedNonEmptyString),
  docsUrl: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  source: Schema.optional(McpConnectorSourceKind),
  catalogId: Schema.optional(TrimmedNonEmptyString),
  registrySource: Schema.optional(McpRegistrySource),
  registryServerName: Schema.optional(TrimmedNonEmptyString),
  registryVersion: Schema.optional(TrimmedNonEmptyString),
  transport: McpConnectorTransportInput,
});
export type McpConnectorUpsertInput = typeof McpConnectorUpsertInput.Type;

export const McpConnectorDeleteInput = Schema.Struct({
  id: McpConnectorId,
});
export type McpConnectorDeleteInput = typeof McpConnectorDeleteInput.Type;

export const McpConnectorSetEnabledInput = Schema.Struct({
  id: McpConnectorId,
  enabled: Schema.Boolean,
});
export type McpConnectorSetEnabledInput = typeof McpConnectorSetEnabledInput.Type;

export const McpConnectorRefreshInput = Schema.Struct({
  id: Schema.optional(McpConnectorId),
});
export type McpConnectorRefreshInput = typeof McpConnectorRefreshInput.Type;

export const McpConnectorOAuthStartInput = Schema.Struct({
  id: McpConnectorId,
  /** Client-observed HTTP origin (for remote/tailscale/dev single-origin callback construction). */
  callbackOrigin: Schema.optional(TrimmedNonEmptyString),
});
export type McpConnectorOAuthStartInput = typeof McpConnectorOAuthStartInput.Type;

export const McpConnectorOAuthAuthorizationCodeStartResult = Schema.Struct({
  kind: Schema.Literal("authorization_code"),
  connectorId: McpConnectorId,
  authorizationUrl: TrimmedNonEmptyString,
  state: TrimmedNonEmptyString,
  redirectUri: TrimmedNonEmptyString,
});
export type McpConnectorOAuthAuthorizationCodeStartResult =
  typeof McpConnectorOAuthAuthorizationCodeStartResult.Type;

export const McpConnectorOAuthDeviceCodeStartResult = Schema.Struct({
  kind: Schema.Literal("device_code"),
  connectorId: McpConnectorId,
  flowId: TrimmedNonEmptyString,
  authorizationUrl: TrimmedNonEmptyString,
  verificationUri: TrimmedNonEmptyString,
  verificationUriComplete: Schema.optional(TrimmedNonEmptyString),
  userCode: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
  intervalSeconds: Schema.Int,
});
export type McpConnectorOAuthDeviceCodeStartResult =
  typeof McpConnectorOAuthDeviceCodeStartResult.Type;

export const McpConnectorOAuthStartResult = Schema.Union([
  McpConnectorOAuthAuthorizationCodeStartResult,
  McpConnectorOAuthDeviceCodeStartResult,
]);
export type McpConnectorOAuthStartResult = typeof McpConnectorOAuthStartResult.Type;

export const McpConnectorOAuthWaitInput = Schema.Struct({
  id: McpConnectorId,
  flowId: Schema.optional(TrimmedNonEmptyString),
});
export type McpConnectorOAuthWaitInput = typeof McpConnectorOAuthWaitInput.Type;

export const McpConnectorOAuthCancelInput = Schema.Struct({
  id: McpConnectorId,
  flowId: Schema.optional(TrimmedNonEmptyString),
});
export type McpConnectorOAuthCancelInput = typeof McpConnectorOAuthCancelInput.Type;

export const McpConnectorOAuthCompleteInput = Schema.Struct({
  id: McpConnectorId,
  /** Full callback URL or `code`/`state` extracted by a remote client. */
  callbackUrl: TrimmedNonEmptyString,
});
export type McpConnectorOAuthCompleteInput = typeof McpConnectorOAuthCompleteInput.Type;

export const McpConnectorOAuthDisconnectInput = Schema.Struct({
  id: McpConnectorId,
});
export type McpConnectorOAuthDisconnectInput = typeof McpConnectorOAuthDisconnectInput.Type;

export const McpLocalConfigSource = Schema.Literals(["codex", "claude", "claude-project"]);
export type McpLocalConfigSource = typeof McpLocalConfigSource.Type;

export const DiscoveredLocalMcpConnector = Schema.Struct({
  suggestedId: McpConnectorId,
  name: TrimmedNonEmptyString,
  source: McpLocalConfigSource,
  sourcePath: TrimmedNonEmptyString,
  enabledInSource: Schema.Boolean,
  alreadyConfigured: Schema.Boolean,
  transportKind: Schema.Literals(["http", "stdio"]),
  summary: TrimmedNonEmptyString,
  authMode: Schema.optional(McpConnectorAuthMode),
  secretCount: Schema.Int,
});
export type DiscoveredLocalMcpConnector = typeof DiscoveredLocalMcpConnector.Type;

export const McpConnectorDiscoverLocalInput = Schema.Struct({
  spaceRoots: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type McpConnectorDiscoverLocalInput = typeof McpConnectorDiscoverLocalInput.Type;

export const McpConnectorDiscoverLocalResult = Schema.Struct({
  entries: Schema.Array(DiscoveredLocalMcpConnector),
});
export type McpConnectorDiscoverLocalResult = typeof McpConnectorDiscoverLocalResult.Type;

export const McpConnectorImportLocalItem = Schema.Struct({
  source: McpLocalConfigSource,
  sourcePath: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  targetId: Schema.optional(McpConnectorId),
});
export type McpConnectorImportLocalItem = typeof McpConnectorImportLocalItem.Type;

export const McpConnectorImportLocalInput = Schema.Struct({
  items: Schema.Array(McpConnectorImportLocalItem),
  spaceRoots: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  enabled: Schema.optional(Schema.Boolean),
  overwrite: Schema.optional(Schema.Boolean),
});
export type McpConnectorImportLocalInput = typeof McpConnectorImportLocalInput.Type;

export const McpConnectorImportLocalSkipped = Schema.Struct({
  name: Schema.String,
  reason: Schema.String,
});
export type McpConnectorImportLocalSkipped = typeof McpConnectorImportLocalSkipped.Type;

export const McpConnectorImportLocalResult = Schema.Struct({
  imported: Schema.Array(McpConnectorView),
  skipped: Schema.Array(McpConnectorImportLocalSkipped),
});
export type McpConnectorImportLocalResult = typeof McpConnectorImportLocalResult.Type;

export const McpConnectorProposalSecretSlot = Schema.Struct({
  key: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
export type McpConnectorProposalSecretSlot = typeof McpConnectorProposalSecretSlot.Type;

export const McpConnectorProposalHttpTransport = Schema.Struct({
  kind: Schema.Literal("http"),
  url: TrimmedNonEmptyString,
  authMode: McpConnectorAuthMode,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretHeaders: Schema.optional(Schema.Array(McpConnectorProposalSecretSlot)),
  bearerDescription: Schema.optional(Schema.String),
  oauth: Schema.optional(McpConnectorOAuthConfig),
});
export type McpConnectorProposalHttpTransport = typeof McpConnectorProposalHttpTransport.Type;

export const McpConnectorProposalStdioTransport = Schema.Struct({
  kind: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(TrimmedNonEmptyString),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  secretEnv: Schema.optional(Schema.Array(McpConnectorProposalSecretSlot)),
});
export type McpConnectorProposalStdioTransport = typeof McpConnectorProposalStdioTransport.Type;

export const McpConnectorProposalTransport = Schema.Union([
  McpConnectorProposalHttpTransport,
  McpConnectorProposalStdioTransport,
]);
export type McpConnectorProposalTransport = typeof McpConnectorProposalTransport.Type;

export const McpConnectorProposal = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  id: McpConnectorId,
  name: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  docsUrl: Schema.optional(TrimmedNonEmptyString),
  catalogId: Schema.optional(TrimmedNonEmptyString),
  registrySource: Schema.optional(McpRegistrySource),
  registryServerName: Schema.optional(TrimmedNonEmptyString),
  registryVersion: Schema.optional(TrimmedNonEmptyString),
  replacesExisting: Schema.optional(Schema.Boolean),
  threadId: Schema.optional(ThreadId),
  transport: McpConnectorProposalTransport,
});
export type McpConnectorProposal = typeof McpConnectorProposal.Type;

export const McpConnectorApproveProposalInput = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  connector: McpConnectorUpsertInput,
  threadId: Schema.optional(ThreadId),
  wakeAgent: Schema.optional(Schema.Boolean),
});
export type McpConnectorApproveProposalInput = typeof McpConnectorApproveProposalInput.Type;

export const McpConnectorApproveProposalResult = Schema.Struct({
  connector: McpConnectorView,
  wokeThread: Schema.Boolean,
});
export type McpConnectorApproveProposalResult = typeof McpConnectorApproveProposalResult.Type;

export const ManagedSkillScope = Schema.Literals(["personal", "space"]);
export type ManagedSkillScope = typeof ManagedSkillScope.Type;

export const INSTALL_SKILL_SLUG = "install-skill";

export const ManagedSkillOrigin = Schema.Literals(["user", "anywork"]);
export type ManagedSkillOrigin = typeof ManagedSkillOrigin.Type;

export const ManagedSkillSourceKind = Schema.Literals([
  "managed",
  "shared",
  "plugin",
  "office",
  "bundled",
]);
export type ManagedSkillSourceKind = typeof ManagedSkillSourceKind.Type;

export const ManagedSkillSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  slug: ManagedSkillSlug,
  displayName: TrimmedNonEmptyString,
  description: Schema.String,
  icon: Schema.optional(TrimmedNonEmptyString),
  brandColor: Schema.optional(TrimmedNonEmptyString),
  iconPath: Schema.optional(TrimmedNonEmptyString),
  iconUrl: Schema.optional(TrimmedNonEmptyString),
  scope: ManagedSkillScope,
  origin: Schema.optional(ManagedSkillOrigin),
  sourceKind: Schema.optional(ManagedSkillSourceKind),
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
  pluginId: Schema.optional(PluginId),
  enabled: Schema.Boolean,
  filePath: TrimmedNonEmptyString,
  projectedPaths: Schema.Array(TrimmedNonEmptyString),
  requiredConnectorIds: Schema.Array(McpConnectorId),
  assetCount: Schema.optional(Schema.Int),
  assetBytes: Schema.optional(Schema.Int),
  hasScripts: Schema.optional(Schema.Boolean),
  updatedAt: Schema.String,
});
export type ManagedSkillSummary = typeof ManagedSkillSummary.Type;

export const ManagedSkillDetail = Schema.Struct({
  ...ManagedSkillSummary.fields,
  instructions: Schema.String,
  rawMarkdown: Schema.String,
  assetPaths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type ManagedSkillDetail = typeof ManagedSkillDetail.Type;

export const ManagedSkillListInput = Schema.Struct({
  spaceRoots: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  locale: Schema.optional(TrimmedNonEmptyString),
});
export type ManagedSkillListInput = typeof ManagedSkillListInput.Type;

export const SkillGroupingOutputGroup = Schema.Struct({
  name: Schema.String,
  keys: Schema.Array(Schema.String),
});
export type SkillGroupingOutputGroup = typeof SkillGroupingOutputGroup.Type;

export const SkillGroupingOutput = Schema.Struct({
  groups: Schema.Array(SkillGroupingOutputGroup),
});
export type SkillGroupingOutput = typeof SkillGroupingOutput.Type;

export const SkillGroupAssignment = Schema.Struct({
  name: TrimmedNonEmptyString,
  skillKeys: Schema.Array(TrimmedNonEmptyString),
});
export type SkillGroupAssignment = typeof SkillGroupAssignment.Type;

export const SkillGroupCatalog = Schema.Struct({
  groups: Schema.Array(SkillGroupAssignment),
  updatedAt: IsoDateTime,
  model: Schema.optional(TrimmedNonEmptyString),
  fingerprint: Schema.optional(TrimmedNonEmptyString),
  locale: Schema.optional(TrimmedNonEmptyString),
});
export type SkillGroupCatalog = typeof SkillGroupCatalog.Type;

/** Stable grouping key for shared (non-exclusive) skills across server and clients. */
export function formatSharedSkillGroupKey(nameOrSlug: string): string {
  return `shared:${nameOrSlug.trim().toLowerCase()}`;
}

/** Stable grouping key for assistant-exclusive built-in/plugin skills. */
export function formatExclusiveSkillGroupKey(providerInstanceId: string, name: string): string {
  return `exclusive:${providerInstanceId.trim()}:${name.trim().toLowerCase()}`;
}

export const ManagedSkillListResult = Schema.Struct({
  skills: Schema.Array(ManagedSkillSummary),
  skillGroups: Schema.optional(SkillGroupCatalog),
  skillGroupsPending: Schema.optional(Schema.Boolean),
});
export type ManagedSkillListResult = typeof ManagedSkillListResult.Type;

export const ManagedSkillGetInput = Schema.Struct({
  scope: ManagedSkillScope,
  slug: ManagedSkillSlug,
  origin: Schema.optional(ManagedSkillOrigin),
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
  pluginId: Schema.optional(PluginId),
});
export type ManagedSkillGetInput = typeof ManagedSkillGetInput.Type;

export const ManagedSkillUpsertInput = Schema.Struct({
  scope: ManagedSkillScope,
  slug: ManagedSkillSlug,
  displayName: TrimmedNonEmptyString,
  description: Schema.String,
  instructions: Schema.String,
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
  enabled: Schema.optional(Schema.Boolean),
  requiredConnectorIds: Schema.optional(Schema.Array(McpConnectorId)),
  overwrite: Schema.optional(Schema.Boolean),
});
export type ManagedSkillUpsertInput = typeof ManagedSkillUpsertInput.Type;

export const ManagedSkillDeleteInput = Schema.Struct({
  scope: ManagedSkillScope,
  slug: ManagedSkillSlug,
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type ManagedSkillDeleteInput = typeof ManagedSkillDeleteInput.Type;

export const ManagedSkillSetEnabledInput = Schema.Struct({
  scope: ManagedSkillScope,
  slug: ManagedSkillSlug,
  origin: Schema.optional(ManagedSkillOrigin),
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
  pluginId: Schema.optional(PluginId),
  enabled: Schema.Boolean,
});
export type ManagedSkillSetEnabledInput = typeof ManagedSkillSetEnabledInput.Type;

export const PluginPackageSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("git"),
    url: TrimmedNonEmptyString,
    ref: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("manifest"),
  }),
]);
export type PluginPackageSource = typeof PluginPackageSource.Type;

export const PluginPackageView = Schema.Struct({
  id: PluginId,
  name: TrimmedNonEmptyString,
  version: TrimmedNonEmptyString,
  description: Schema.String,
  author: Schema.optional(Schema.String),
  homepage: Schema.optional(Schema.String),
  scope: ManagedSkillScope,
  spaceRoot: Schema.optional(TrimmedNonEmptyString),
  source: PluginPackageSource,
  enabled: Schema.Boolean,
  skills: Schema.Array(ManagedSkillSummary),
  connectorIds: Schema.Array(McpConnectorId),
  installedAt: Schema.String,
  updatedAt: Schema.String,
});
export type PluginPackageView = typeof PluginPackageView.Type;

export const PluginPackageListInput = Schema.Struct({
  spaceRoots: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type PluginPackageListInput = typeof PluginPackageListInput.Type;

export const PluginPackageListResult = Schema.Struct({
  packages: Schema.Array(PluginPackageView),
});
export type PluginPackageListResult = typeof PluginPackageListResult.Type;

export const PluginPackageImportInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("git"),
    url: TrimmedNonEmptyString,
    ref: Schema.optional(TrimmedNonEmptyString),
    scope: ManagedSkillScope,
    spaceRoot: Schema.optional(TrimmedNonEmptyString),
    enableConnectors: Schema.optional(Schema.Boolean),
    overwrite: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("manifest"),
    manifestJson: TrimmedNonEmptyString,
    skills: Schema.optional(
      Schema.Array(
        Schema.Struct({
          slug: ManagedSkillSlug,
          content: TrimmedNonEmptyString,
        }),
      ),
    ),
    scope: ManagedSkillScope,
    spaceRoot: Schema.optional(TrimmedNonEmptyString),
    enableConnectors: Schema.optional(Schema.Boolean),
    overwrite: Schema.optional(Schema.Boolean),
  }),
]);
export type PluginPackageImportInput = typeof PluginPackageImportInput.Type;

export const PluginPackageSetEnabledInput = Schema.Struct({
  id: PluginId,
  enabled: Schema.Boolean,
});
export type PluginPackageSetEnabledInput = typeof PluginPackageSetEnabledInput.Type;

export const PluginPackageDeleteInput = Schema.Struct({
  id: PluginId,
});
export type PluginPackageDeleteInput = typeof PluginPackageDeleteInput.Type;

export const PluginPackageRefreshInput = Schema.Struct({
  id: PluginId,
});
export type PluginPackageRefreshInput = typeof PluginPackageRefreshInput.Type;

export const PluginErrorCode = Schema.Literals([
  "invalid_input",
  "not_found",
  "already_exists",
  "path_out_of_bounds",
  "transport_error",
  "oauth_error",
  "import_error",
  "policy_denied",
  "internal_error",
]);
export type PluginErrorCode = typeof PluginErrorCode.Type;

export class PluginError extends Schema.TaggedError<PluginError>()("PluginError", {
  code: PluginErrorCode,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
