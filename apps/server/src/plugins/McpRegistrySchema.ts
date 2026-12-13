import type {
  McpConnectorAuthMode,
  McpRegistryHttpInstallOption,
  McpRegistryInputField,
  McpRegistryInstallOption,
  McpRegistryServerEntry,
  McpRegistrySource,
  McpRegistryStdioInstallOption,
  McpRegistryTrustTier,
} from "@t3tools/contracts";
import { isRecordObject } from "@t3tools/shared/mcpHub";

const MAX_URL_LENGTH = 1024;
const MAX_PACKAGE_TOKEN_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 400;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const TEMPLATE_VARIABLE_PATTERN = /\{([A-Za-z0-9_.-]+)\}/g;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SENSITIVE_NAME_PATTERN =
  /(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE|PAT)$/i;
const SENSITIVE_HEADER_PATTERN =
  /^(?:authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie)$/i;

const RASTER_MIME_TYPES = new Set(["image/png", "image/webp", "image/jpeg", "image/jpg"]);
const RASTER_EXT_PATTERN = /\.(?:png|webp|jpe?g|ico)(?:$|[?#])/i;

export interface ParsedRegistryPage {
  readonly entries: ReadonlyArray<McpRegistryServerEntry>;
  readonly nextCursor?: string;
  readonly totalCount?: number;
}

function readTrimmedString(value: unknown, maxLength?: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (maxLength !== undefined && trimmed.length > maxLength) {
    return trimmed.slice(0, maxLength).trimEnd();
  }
  return trimmed;
}

export function sanitizeSafeHttpsUrl(raw: unknown): string | undefined {
  const trimmed = readTrimmedString(raw);
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || !parsed.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function sanitizeSafeHttpsUrlTemplate(raw: unknown): string | undefined {
  const trimmed = readTrimmedString(raw);
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || CONTROL_CHAR_PATTERN.test(trimmed)) {
    return undefined;
  }
  const probe = trimmed.replace(TEMPLATE_VARIABLE_PATTERN, "placeholder");
  try {
    const parsed = new URL(probe);
    if (parsed.protocol !== "https:" || !parsed.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

export function hasUnresolvedUrlTemplateVariable(url: string): boolean {
  return /\{[A-Za-z0-9_.-]+\}/.test(url);
}

function isSafePackageToken(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_PACKAGE_TOKEN_LENGTH) return false;
  if (raw.startsWith("-")) return false;
  if (CONTROL_CHAR_PATTERN.test(raw) || /\s/.test(raw)) return false;
  return true;
}

function deriveNamespace(serverName: string): string {
  const slashIndex = serverName.indexOf("/");
  return slashIndex > 0 ? serverName.slice(0, slashIndex) : serverName;
}

function deriveRegistryTrustTier(
  source: McpRegistrySource,
  serverName: string,
): McpRegistryTrustTier {
  if (source === "github") return "github_curated";
  const namespace = deriveNamespace(serverName).toLowerCase();
  if (namespace.startsWith("io.github.") || namespace === "io.github") {
    return "community_namespace";
  }
  if (namespace.includes(".")) {
    return "domain_verified";
  }
  return "community_namespace";
}

function humanizeServerName(serverName: string): string {
  const slashIndex = serverName.indexOf("/");
  const base = slashIndex >= 0 ? serverName.slice(slashIndex + 1) : serverName;
  const cleaned = base
    .replace(/^mcp[-_]/i, "")
    .replace(/[-_]mcp$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!cleaned) return serverName;
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function scoreIconFormat(src: string, mimeType: string | undefined): number {
  const normalizedMime = mimeType?.toLowerCase();
  if (normalizedMime && RASTER_MIME_TYPES.has(normalizedMime)) return 3;
  if (RASTER_EXT_PATTERN.test(src)) return 2;
  if (normalizedMime === "image/svg+xml" || /\.svg(?:$|[?#])/i.test(src)) return 1;
  return 2;
}

interface IconCandidate {
  readonly src: string;
  readonly theme: "light" | "dark" | "any";
  readonly score: number;
}

function pickRegistryIcons(
  rawIcons: unknown,
  githubMeta: Readonly<Record<string, unknown>> | undefined,
): { readonly iconUrl?: string; readonly darkIconUrl?: string } {
  const candidates: Array<IconCandidate> = [];
  if (Array.isArray(rawIcons)) {
    for (const item of rawIcons) {
      if (!isRecordObject(item)) continue;
      const src = sanitizeSafeHttpsUrl(item.src);
      if (!src) continue;
      const mimeType = readTrimmedString(item.mimeType);
      const rawTheme = readTrimmedString(item.theme)?.toLowerCase();
      const theme: IconCandidate["theme"] =
        rawTheme === "light" ? "light" : rawTheme === "dark" ? "dark" : "any";
      candidates.push({ src, theme, score: scoreIconFormat(src, mimeType) });
    }
  }

  const pickBest = (predicate: (candidate: IconCandidate) => boolean): string | undefined => {
    let best: IconCandidate | undefined;
    for (const candidate of candidates) {
      if (!predicate(candidate)) continue;
      if (!best || candidate.score > best.score) {
        best = candidate;
      }
    }
    return best?.src;
  };

  const fallbackPreferred = sanitizeSafeHttpsUrl(githubMeta?.preferredImage);
  const fallbackAvatar = sanitizeSafeHttpsUrl(githubMeta?.ownerAvatarUrl);

  const iconUrl =
    pickBest((c) => c.theme === "light") ??
    pickBest((c) => c.theme === "any") ??
    pickBest((c) => c.theme === "dark") ??
    fallbackPreferred ??
    fallbackAvatar;

  const darkSpecific = pickBest((c) => c.theme === "dark");
  const darkIconUrl = darkSpecific && darkSpecific !== iconUrl ? darkSpecific : undefined;

  return {
    ...(iconUrl !== undefined ? { iconUrl } : {}),
    ...(darkIconUrl !== undefined ? { darkIconUrl } : {}),
  };
}

function parseInputField(
  name: string,
  raw: unknown,
  options: { readonly defaultSecret?: boolean; readonly valueTemplate?: string } = {},
): McpRegistryInputField {
  const obj = isRecordObject(raw) ? raw : {};
  const description = readTrimmedString(obj.description, 240);
  const defaultValue = typeof obj.default === "string" ? obj.default : undefined;
  const format = readTrimmedString(obj.format, 40);
  const choices = Array.isArray(obj.choices)
    ? obj.choices.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : undefined;
  const isSecret =
    obj.isSecret === true ||
    options.defaultSecret === true ||
    SENSITIVE_NAME_PATTERN.test(name) ||
    SENSITIVE_HEADER_PATTERN.test(name);
  const isRequired = obj.isRequired === true;

  return {
    name,
    ...(description !== undefined ? { description } : {}),
    isRequired,
    isSecret,
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(options.valueTemplate !== undefined ? { valueTemplate: options.valueTemplate } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(choices && choices.length > 0 ? { choices } : {}),
  };
}

function firstTemplateVariableMeta(
  valueTemplate: string | undefined,
  variablesObj: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (!valueTemplate || !isRecordObject(variablesObj)) return undefined;
  const match = /\{([A-Za-z0-9_.-]+)\}/.exec(valueTemplate);
  const key = match?.[1];
  if (!key) return undefined;
  const entry = variablesObj[key];
  return isRecordObject(entry) ? entry : undefined;
}

function parseRemoteInstallOption(raw: unknown): McpRegistryHttpInstallOption | undefined {
  if (!isRecordObject(raw)) return undefined;
  const rawType = readTrimmedString(raw.type)?.toLowerCase();
  if (rawType !== "streamable-http" && rawType !== "sse") return undefined;
  const urlTemplate = sanitizeSafeHttpsUrlTemplate(raw.url);
  if (!urlTemplate) return undefined;

  const urlVariablesMap = new Map<string, McpRegistryInputField>();
  const rawVariables = isRecordObject(raw.variables) ? raw.variables : undefined;
  for (const match of urlTemplate.matchAll(TEMPLATE_VARIABLE_PATTERN)) {
    const varName = match[1];
    if (!varName || urlVariablesMap.has(varName)) continue;
    const meta = rawVariables?.[varName];
    const parsed = parseInputField(varName, meta);
    urlVariablesMap.set(varName, {
      ...parsed,
      isRequired: true,
    });
  }

  const headers: Array<McpRegistryInputField> = [];
  let hasBearerHeader = false;
  let bearerDescription: string | undefined;
  let bearerRequired = false;

  if (Array.isArray(raw.headers)) {
    for (const rawHeader of raw.headers) {
      if (!isRecordObject(rawHeader)) continue;
      const headerName = readTrimmedString(rawHeader.name, 128);
      if (!headerName || CONTROL_CHAR_PATTERN.test(headerName)) continue;
      const rawValue = readTrimmedString(rawHeader.value, 512);
      const nestedVar = firstTemplateVariableMeta(rawValue, rawHeader.variables);
      const mergedRaw: Record<string, unknown> = {
        ...nestedVar,
        ...rawHeader,
      };
      const lowerName = headerName.toLowerCase();
      const looksLikeBearer =
        lowerName === "authorization" &&
        ((rawValue !== undefined && /^Bearer\s+/i.test(rawValue)) ||
          (rawValue === undefined &&
            (typeof mergedRaw.description !== "string" ||
              /\bbearer\b|\bapi\s*key\b|\btoken\b/i.test(mergedRaw.description))));

      if (looksLikeBearer) {
        hasBearerHeader = true;
        bearerDescription = readTrimmedString(mergedRaw.description, 240);
        bearerRequired = mergedRaw.isRequired === true;
        continue;
      }

      const valueTemplate =
        rawValue !== undefined && hasUnresolvedUrlTemplateVariable(rawValue) ? rawValue : undefined;
      headers.push(
        parseInputField(headerName, mergedRaw, {
          defaultSecret: nestedVar?.isSecret === true || SENSITIVE_HEADER_PATTERN.test(headerName),
          ...(valueTemplate !== undefined ? { valueTemplate } : {}),
        }),
      );
      if (rawValue !== undefined && valueTemplate === undefined) {
        const last = headers[headers.length - 1];
        if (last && last.defaultValue === undefined) {
          headers[headers.length - 1] = { ...last, defaultValue: rawValue };
        }
      }
    }
  }

  let suggestedAuthMode: McpConnectorAuthMode;
  if (hasBearerHeader) {
    suggestedAuthMode = "bearer";
  } else if (headers.length > 0) {
    suggestedAuthMode = "headers";
  } else {
    suggestedAuthMode = "oauth";
  }

  return {
    kind: "http",
    transportType: rawType,
    urlTemplate,
    urlVariables: [...urlVariablesMap.values()],
    headers,
    suggestedAuthMode,
    ...(bearerDescription !== undefined ? { bearerDescription } : {}),
    ...(hasBearerHeader ? { bearerRequired } : {}),
  };
}

function parseLiteralPackageArgs(rawArgs: unknown): Array<string> {
  if (!Array.isArray(rawArgs)) return [];
  const args: Array<string> = [];
  for (const item of rawArgs) {
    if (!isRecordObject(item)) continue;
    const type = readTrimmedString(item.type);
    const value = readTrimmedString(item.value ?? item.default, 200);
    if (value && (CONTROL_CHAR_PATTERN.test(value) || hasUnresolvedUrlTemplateVariable(value))) {
      continue;
    }
    if (type === "named") {
      const flagName = readTrimmedString(item.name, 80);
      if (!flagName || CONTROL_CHAR_PATTERN.test(flagName) || /\s/.test(flagName)) continue;
      if (!flagName.startsWith("-")) continue;
      if (value) {
        args.push(flagName, value);
      } else if (item.isRequired === true && item.format === "boolean") {
        args.push(flagName);
      }
    } else if (type === "positional" && value && !value.startsWith("-")) {
      args.push(value);
    }
  }
  return args;
}

function parsePackageInstallOption(raw: unknown): McpRegistryStdioInstallOption | undefined {
  if (!isRecordObject(raw)) return undefined;
  const registryType = readTrimmedString(raw.registryType)?.toLowerCase();
  if (registryType !== "npm" && registryType !== "pypi" && registryType !== "oci") {
    return undefined;
  }

  if (isRecordObject(raw.transport)) {
    const transportType = readTrimmedString(raw.transport.type)?.toLowerCase();
    if (transportType && transportType !== "stdio") {
      return undefined;
    }
  }

  const identifier = readTrimmedString(raw.identifier);
  if (!identifier || !isSafePackageToken(identifier)) return undefined;

  const rawVersion = readTrimmedString(raw.version);
  const packageVersion =
    rawVersion && isSafePackageToken(rawVersion) && rawVersion !== "latest"
      ? rawVersion
      : undefined;

  const envVars: Array<McpRegistryInputField> = [];
  const seenEnv = new Set<string>();
  if (Array.isArray(raw.environmentVariables)) {
    for (const rawEnv of raw.environmentVariables) {
      if (!isRecordObject(rawEnv)) continue;
      const envName = readTrimmedString(rawEnv.name, 128);
      if (!envName || !ENV_NAME_PATTERN.test(envName) || seenEnv.has(envName)) continue;
      seenEnv.add(envName);
      envVars.push(parseInputField(envName, rawEnv));
    }
  }

  const extraPackageArgs = parseLiteralPackageArgs(raw.packageArguments);

  let command: string;
  let args: Array<string>;
  if (registryType === "npm") {
    command = "npx";
    const pinned = packageVersion ? `${identifier}@${packageVersion}` : identifier;
    args = ["-y", pinned, ...extraPackageArgs];
  } else if (registryType === "pypi") {
    command = "uvx";
    const pinned = packageVersion ? `${identifier}==${packageVersion}` : identifier;
    args = [pinned, ...extraPackageArgs];
  } else {
    command = "docker";
    const envFlags: Array<string> = [];
    for (const envVar of envVars) {
      envFlags.push("-e", envVar.name);
    }
    const hasTagOrDigest = identifier.includes("@sha256:") || /:[A-Za-z0-9_.-]+$/.test(identifier);
    const pinned =
      packageVersion && !hasTagOrDigest ? `${identifier}:${packageVersion}` : identifier;
    args = ["run", "-i", "--rm", ...envFlags, pinned, ...extraPackageArgs];
  }

  return {
    kind: "stdio",
    registryType,
    packageIdentifier: identifier,
    ...(packageVersion !== undefined ? { packageVersion } : {}),
    command,
    args,
    envVars,
  };
}

function installOptionPriority(option: McpRegistryInstallOption): number {
  if (option.kind === "http") {
    return option.transportType === "streamable-http" ? 0 : 1;
  }
  switch (option.registryType) {
    case "npm":
      return 2;
    case "pypi":
      return 3;
    case "oci":
      return 4;
  }
}

function parseRegistryServerItem(
  rawItem: unknown,
  source: McpRegistrySource,
): McpRegistryServerEntry | undefined {
  if (!isRecordObject(rawItem)) return undefined;
  const serverObj = isRecordObject(rawItem.server) ? rawItem.server : rawItem;
  const outerMeta = isRecordObject(rawItem._meta) ? rawItem._meta : undefined;
  const officialMeta =
    outerMeta && isRecordObject(outerMeta["io.modelcontextprotocol.registry/official"])
      ? outerMeta["io.modelcontextprotocol.registry/official"]
      : undefined;

  const status = readTrimmedString(officialMeta?.status)?.toLowerCase();
  if (status === "deleted" || status === "deprecated") return undefined;

  const serverName = readTrimmedString(serverObj.name, 200);
  if (!serverName || CONTROL_CHAR_PATTERN.test(serverName)) return undefined;

  const innerMeta = isRecordObject(serverObj._meta) ? serverObj._meta : undefined;
  const publisherMeta =
    innerMeta && isRecordObject(innerMeta["io.modelcontextprotocol.registry/publisher-provided"])
      ? innerMeta["io.modelcontextprotocol.registry/publisher-provided"]
      : undefined;
  const githubMeta =
    publisherMeta && isRecordObject(publisherMeta.github) ? publisherMeta.github : undefined;

  const installOptions: Array<McpRegistryInstallOption> = [];
  if (Array.isArray(serverObj.remotes)) {
    for (const remote of serverObj.remotes) {
      const parsed = parseRemoteInstallOption(remote);
      if (parsed) installOptions.push(parsed);
    }
  }
  if (Array.isArray(serverObj.packages)) {
    for (const pkg of serverObj.packages) {
      const parsed = parsePackageInstallOption(pkg);
      if (parsed) installOptions.push(parsed);
    }
  }
  if (installOptions.length === 0) return undefined;

  installOptions.sort((a, b) => installOptionPriority(a) - installOptionPriority(b));

  const title =
    readTrimmedString(serverObj.title, 120) ??
    readTrimmedString(githubMeta?.displayName, 120) ??
    humanizeServerName(serverName);
  const description = readTrimmedString(serverObj.description, MAX_DESCRIPTION_LENGTH) ?? "";
  const version = readTrimmedString(serverObj.version, 80) ?? "latest";
  const namespace = deriveNamespace(serverName);
  const trustTier = deriveRegistryTrustTier(source, serverName);
  const websiteUrl = sanitizeSafeHttpsUrl(serverObj.websiteUrl);
  const repositoryUrl = isRecordObject(serverObj.repository)
    ? sanitizeSafeHttpsUrl(serverObj.repository.url)
    : undefined;
  const icons = pickRegistryIcons(serverObj.icons, githubMeta);
  const rawStars = githubMeta?.stargazerCount;
  const stargazerCount =
    typeof rawStars === "number" && Number.isInteger(rawStars) && rawStars >= 0
      ? rawStars
      : undefined;
  const publishedAt = readTrimmedString(officialMeta?.publishedAt, 64);
  const updatedAt = readTrimmedString(officialMeta?.updatedAt, 64);
  const hasRemote = installOptions.some((option) => option.kind === "http");
  const hasLocal = installOptions.some((option) => option.kind === "stdio");

  return {
    serverName,
    title,
    description,
    version,
    source,
    trustTier,
    namespace,
    ...(websiteUrl !== undefined ? { websiteUrl } : {}),
    ...(repositoryUrl !== undefined ? { repositoryUrl } : {}),
    ...(icons.iconUrl !== undefined ? { iconUrl: icons.iconUrl } : {}),
    ...(icons.darkIconUrl !== undefined ? { darkIconUrl: icons.darkIconUrl } : {}),
    ...(stargazerCount !== undefined ? { stargazerCount } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    installOptions,
    hasRemote,
    hasLocal,
  };
}

export function parseRegistryPageResponse(
  rawJson: unknown,
  source: McpRegistrySource,
): ParsedRegistryPage | undefined {
  if (!isRecordObject(rawJson) || !Array.isArray(rawJson.servers)) {
    return undefined;
  }
  const seen = new Set<string>();
  const entries: Array<McpRegistryServerEntry> = [];
  for (const item of rawJson.servers) {
    const parsed = parseRegistryServerItem(item, source);
    if (!parsed || seen.has(parsed.serverName)) continue;
    seen.add(parsed.serverName);
    entries.push(parsed);
  }
  const metadata = isRecordObject(rawJson.metadata) ? rawJson.metadata : undefined;
  const nextCursor = readTrimmedString(metadata?.nextCursor, 512);
  const rawTotal = metadata?.total;
  const totalCount =
    typeof rawTotal === "number" && Number.isInteger(rawTotal) && rawTotal >= 0
      ? rawTotal
      : undefined;
  return {
    entries,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(totalCount !== undefined ? { totalCount } : {}),
  };
}
