import type {
  McpConnectorCatalogEntry,
  McpConnectorSecretValueInput,
  McpConnectorView,
  McpRegistryHttpInstallOption,
  McpRegistryInputField,
  McpRegistryServerEntry,
} from "@t3tools/contracts";

export const OFFICIAL_REGISTRY_MIN_QUERY_CHARS = 3;

const GENERIC_SERVER_SEGMENTS = new Set(["mcp", "mcp-server", "server", "remote", "official"]);
const TEMPLATE_VARIABLE_PATTERN = /\{([A-Za-z0-9_.-]+)\}/g;

export function unicodeCharLength(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

export function slugifyConnectorId(raw: string, maxLen = 48): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, maxLen)
    .replace(/^[-_]+|[-_]+$/g, "");
}

function normalizeMcpUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export function suggestRegistryConnectorId(entry: McpRegistryServerEntry): string {
  const slashIndex = entry.serverName.indexOf("/");
  const trailing = slashIndex >= 0 ? entry.serverName.slice(slashIndex + 1) : entry.serverName;
  const trailingSlug = slugifyConnectorId(trailing);
  if (trailingSlug && !GENERIC_SERVER_SEGMENTS.has(trailingSlug)) {
    return trailingSlug;
  }
  const titleSlug = slugifyConnectorId(entry.title);
  if (titleSlug && !GENERIC_SERVER_SEGMENTS.has(titleSlug)) {
    return titleSlug;
  }
  const nsParts = entry.namespace.split(".").filter(Boolean);
  const lastNs = nsParts[nsParts.length - 1] ?? entry.namespace;
  return slugifyConnectorId(lastNs) || slugifyConnectorId(entry.serverName) || "mcp-connector";
}

export function stripBearerPrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

export function hasUnresolvedTemplateVariable(raw: string): boolean {
  return /\{[A-Za-z0-9_.-]+\}/.test(raw);
}

export function expandUrlTemplate(
  urlTemplate: string,
  values: Readonly<Record<string, string>>,
): { readonly url: string; readonly missingVariables: ReadonlyArray<string> } {
  const schemeEnd = urlTemplate.indexOf("://");
  const authorityStart = schemeEnd >= 0 ? schemeEnd + 3 : 0;
  const pathStart = urlTemplate.indexOf("/", authorityStart);
  const authorityEnd = pathStart >= 0 ? pathStart : urlTemplate.length;

  const missing: Array<string> = [];
  const seenMissing = new Set<string>();

  const expanded = urlTemplate.replace(
    TEMPLATE_VARIABLE_PATTERN,
    (fullMatch, varName: string, offset: number) => {
      const trimmed = (values[varName] ?? "").trim();
      if (!trimmed) {
        if (!seenMissing.has(varName)) {
          seenMissing.add(varName);
          missing.push(varName);
        }
        return fullMatch;
      }
      const inAuthority = offset >= authorityStart && offset < authorityEnd;
      if (inAuthority) {
        // Keep hostname characters (dots, hyphens) unencoded; reject path/auth separators.
        if (/[\s/@?#\\]/.test(trimmed)) {
          if (!seenMissing.has(varName)) {
            seenMissing.add(varName);
            missing.push(varName);
          }
          return fullMatch;
        }
        return trimmed;
      }
      return encodeURIComponent(trimmed);
    },
  );

  return { url: expanded, missingVariables: missing };
}

function formatFieldTemplateValue(rawValue: string, valueTemplate: string | undefined): string {
  const trimmed = rawValue.trim();
  if (!trimmed || !valueTemplate) return trimmed;
  const match = /^([^{]*)\{[A-Za-z0-9_.-]+\}(.*)$/.exec(valueTemplate);
  if (!match) return trimmed;
  const prefix = match[1] ?? "";
  const suffix = match[2] ?? "";
  if (prefix && trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed;
  }
  return `${prefix}${trimmed}${suffix}`;
}

export function initialFieldValues(
  fields: ReadonlyArray<McpRegistryInputField>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of fields) {
    result[field.name] = field.defaultValue ?? "";
  }
  return result;
}

export function splitFieldValues(
  fields: ReadonlyArray<McpRegistryInputField>,
  values: Readonly<Record<string, string>>,
): {
  readonly plain: Record<string, string>;
  readonly secrets: Record<string, McpConnectorSecretValueInput>;
  readonly missingRequired: ReadonlyArray<string>;
} {
  const plain: Record<string, string> = {};
  const secrets: Record<string, McpConnectorSecretValueInput> = {};
  const missingRequired: Array<string> = [];

  for (const field of fields) {
    const raw = (values[field.name] ?? "").trim();
    if (!raw) {
      if (field.isRequired) {
        missingRequired.push(field.name);
      }
      continue;
    }
    const formatted = formatFieldTemplateValue(raw, field.valueTemplate);
    if (field.isSecret) {
      secrets[field.name] = { kind: "literal", value: formatted };
    } else {
      plain[field.name] = formatted;
    }
  }

  return { plain, secrets, missingRequired };
}

export function matchInstalledCatalogConnector(
  entry: McpConnectorCatalogEntry,
  connectors: ReadonlyArray<McpConnectorView>,
): McpConnectorView | undefined {
  const normalizedUrl = normalizeMcpUrl(entry.url);
  for (const connector of connectors) {
    if (connector.id === entry.id || connector.catalogId === entry.id) {
      return connector;
    }
    if (
      connector.transport.kind === "http" &&
      normalizeMcpUrl(connector.transport.url) === normalizedUrl
    ) {
      return connector;
    }
  }
  return undefined;
}

export function matchInstalledRegistryConnector(
  entry: McpRegistryServerEntry,
  connectors: ReadonlyArray<McpConnectorView>,
): McpConnectorView | undefined {
  for (const connector of connectors) {
    if (connector.registryServerName === entry.serverName) {
      return connector;
    }
  }
  const remoteUrls = new Set<string>();
  for (const option of entry.installOptions) {
    if (option.kind === "http" && !hasUnresolvedTemplateVariable(option.urlTemplate)) {
      remoteUrls.add(normalizeMcpUrl(option.urlTemplate));
    }
  }
  if (remoteUrls.size > 0) {
    for (const connector of connectors) {
      if (
        connector.transport.kind === "http" &&
        remoteUrls.has(normalizeMcpUrl(connector.transport.url))
      ) {
        return connector;
      }
    }
  }
  const suggestedId = suggestRegistryConnectorId(entry);
  for (const connector of connectors) {
    if (connector.id === suggestedId && connector.source === "registry") {
      return connector;
    }
  }
  return undefined;
}

export function dedupeRegistryAgainstCatalog(
  registryEntries: ReadonlyArray<McpRegistryServerEntry>,
  catalogEntries: ReadonlyArray<McpConnectorCatalogEntry>,
): ReadonlyArray<McpRegistryServerEntry> {
  if (catalogEntries.length === 0) return registryEntries;
  const catalogUrls = new Set<string>(catalogEntries.map((entry) => normalizeMcpUrl(entry.url)));
  const catalogNames = new Set<string>(
    catalogEntries.map((entry) => entry.name.trim().toLowerCase()),
  );
  return registryEntries.filter((entry) => {
    const httpOptions = entry.installOptions.filter(
      (option): option is McpRegistryHttpInstallOption => option.kind === "http",
    );
    for (const option of httpOptions) {
      if (
        !hasUnresolvedTemplateVariable(option.urlTemplate) &&
        catalogUrls.has(normalizeMcpUrl(option.urlTemplate))
      ) {
        return false;
      }
    }
    if (entry.hasRemote && catalogNames.has(entry.title.trim().toLowerCase())) {
      return false;
    }
    return true;
  });
}

export function isRasterImageUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (!url.startsWith("https://")) return false;
  return !/\.svg(?:$|[?#])/i.test(url);
}

export function formatCompactStarCount(count: number): string {
  if (count >= 100_000) {
    return `${Math.round(count / 1000)}k`;
  }
  if (count >= 1_000) {
    return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(count);
}

export function formatCommandPreview(command: string, args: ReadonlyArray<string>): string {
  if (args.length === 0) return command;
  return `${command} ${args
    .map((arg) => (arg.length === 0 || /[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ")}`;
}

export function primaryRegistryDocsUrl(entry: McpRegistryServerEntry): string | undefined {
  return entry.websiteUrl ?? entry.repositoryUrl;
}
