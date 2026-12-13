import {
  DEFAULT_MODEL_BY_PROVIDER,
  INSTALL_SKILL_SLUG,
  formatExclusiveSkillGroupKey,
  formatSharedSkillGroupKey,
  type EnvironmentId,
  type ManagedSkillScope,
  type ManagedSkillSourceKind,
  type ManagedSkillSummary,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type SkillGroupCatalog,
} from "@t3tools/contracts";

export { INSTALL_SKILL_SLUG, formatExclusiveSkillGroupKey, formatSharedSkillGroupKey };

import {
  isProviderSkillUserInvocable,
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "./providerSkills.ts";

const CUSTOMIZE_TABS = ["connectors", "skills"] as const;
export type CustomizeTab = (typeof CUSTOMIZE_TABS)[number];

export type SkillScopeFilter = "all" | "anywork" | "user";
export type SkillScopeBucket = "space" | "personal" | "provider";

export interface CustomizeSkillProviderSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly providers: ReadonlyArray<ServerProvider>;
}

export interface ReconciledProviderRef {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerDriver: ProviderDriverKind;
  readonly providerDisplayName: string;
  readonly path: string;
}

export interface ReconciledManagedSkill {
  readonly skill: ManagedSkillSummary;
  readonly syncedProviders: ReadonlyArray<ReconciledProviderRef>;
}

export interface ReconciledDiscoveredSkill {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly normalizedName: string;
  readonly scopeBucket: SkillScopeBucket;
  readonly sourceKind: ProviderSkillSourceKind;
  readonly skill: ServerProviderSkill;
  readonly primaryProvider: ReconciledProviderRef;
  readonly providers: ReadonlyArray<ReconciledProviderRef>;
  readonly paths: ReadonlyArray<string>;
  /** Set when the skill is a provider built-in/plugin skill restricted to that provider instance. */
  readonly exclusiveProvider: ReconciledProviderRef | null;
}

export interface ReconciledProviderSkillGroup {
  readonly key: string;
  readonly provider: ReconciledProviderRef;
  readonly skills: ReadonlyArray<ReconciledDiscoveredSkill>;
}

export interface ReconciledCustomizeSkills {
  /** Bundled skills supplied directly by AnyWork (e.g. managed Office runtime skills). */
  readonly anywork: ReadonlyArray<ReconciledManagedSkill>;
  /** User-created skills and imported plugin packages managed by AnyWork. */
  readonly userManaged: ReadonlyArray<ReconciledManagedSkill>;
  /** User-installed personal and project skills discovered from local agent skill folders. */
  readonly userDiscovered: ReadonlyArray<ReconciledDiscoveredSkill>;
  /** Provider-specific built-in/plugin skills that can only run in their owning provider. */
  readonly providerExclusive: ReadonlyArray<ReconciledDiscoveredSkill>;
  /** `providerExclusive` grouped separately per provider instance. */
  readonly providerExclusiveGroups: ReadonlyArray<ReconciledProviderSkillGroup>;
  readonly providerDisplayNames: ReadonlyArray<string>;
  readonly scopeCounts: Readonly<Record<SkillScopeFilter, number>>;
}

export interface FilteredCustomizeSkills {
  readonly anywork: ReadonlyArray<ReconciledManagedSkill>;
  readonly userManaged: ReadonlyArray<ReconciledManagedSkill>;
  readonly userDiscovered: ReadonlyArray<ReconciledDiscoveredSkill>;
  readonly providerExclusive: ReadonlyArray<ReconciledDiscoveredSkill>;
  readonly providerExclusiveGroups: ReadonlyArray<ReconciledProviderSkillGroup>;
  readonly totalCount: number;
}

export function isCustomizeTab(value: unknown): value is CustomizeTab {
  return value === "connectors" || value === "skills";
}

/**
 * Parses a Customize tab key, mapping legacy `plugins` URLs to `connectors`.
 * Callers handling redirects for legacy `integrations` should inspect raw input first.
 */
export function normalizeCustomizeTab(value: unknown): CustomizeTab | undefined {
  if (value === "connectors" || value === "skills") return value;
  if (value === "plugins") return "connectors";
  return undefined;
}

function isInternalDevProvider(provider: {
  readonly driver: string;
  readonly instanceId: string;
}): boolean {
  return provider.driver === "replay" || provider.instanceId === "devReplay";
}

export function normalizeSkillScopeBucket(sourceKind: ProviderSkillSourceKind): SkillScopeBucket {
  if (sourceKind === "repo" || sourceKind === "project") return "space";
  if (sourceKind === "app" || sourceKind === "system") return "provider";
  return "personal";
}

const SKILL_ACRONYMS = new Map<string, string>([
  ["ai", "AI"],
  ["api", "API"],
  ["apis", "APIs"],
  ["aws", "AWS"],
  ["cdk", "CDK"],
  ["cli", "CLI"],
  ["cloudformation", "CloudFormation"],
  ["css", "CSS"],
  ["csv", "CSV"],
  ["db", "DB"],
  ["devops", "DevOps"],
  ["docx", "DOCX"],
  ["dynamodb", "DynamoDB"],
  ["ec2", "EC2"],
  ["ecs", "ECS"],
  ["eks", "EKS"],
  ["gcp", "GCP"],
  ["github", "GitHub"],
  ["graphql", "GraphQL"],
  ["html", "HTML"],
  ["http", "HTTP"],
  ["iam", "IAM"],
  ["ide", "IDE"],
  ["ios", "iOS"],
  ["javascript", "JavaScript"],
  ["json", "JSON"],
  ["llm", "LLM"],
  ["mcp", "MCP"],
  ["ml", "ML"],
  ["oauth", "OAuth"],
  ["openai", "OpenAI"],
  ["pdf", "PDF"],
  ["postgresql", "PostgreSQL"],
  ["pptx", "PPTX"],
  ["pr", "PR"],
  ["prs", "PRs"],
  ["rds", "RDS"],
  ["s3", "S3"],
  ["sdk", "SDK"],
  ["sql", "SQL"],
  ["sso", "SSO"],
  ["t3", "T3"],
  ["typescript", "TypeScript"],
  ["ui", "UI"],
  ["url", "URL"],
  ["ux", "UX"],
  ["vpc", "VPC"],
  ["xlsx", "XLSX"],
]);

const MINOR_TITLE_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "via",
  "with",
]);

/** Converts raw skill slugs (e.g. `aws-billing-and-cost-management`) into readable Title Case. */
export function humanizeSkillDisplayName(skill: {
  readonly name: string;
  readonly displayName?: string | null | undefined;
}): string {
  const rawDisplay = skill.displayName?.trim();
  const base = rawDisplay && rawDisplay.length > 0 ? rawDisplay : skill.name.trim();
  if (!base) return "";
  if (rawDisplay && !/^[a-z0-9_-]+$/.test(rawDisplay)) {
    return rawDisplay;
  }
  const tokens = base.split(/[-_\s]+/).filter(Boolean);
  if (tokens.length === 0) return base;
  return tokens
    .map((token, index) => {
      const lower = token.toLowerCase();
      const acronym = SKILL_ACRONYMS.get(lower);
      if (acronym) return acronym;
      if (index > 0 && MINOR_TITLE_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

export function slugifySkillName(input: string): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized.slice(0, 64);
}

export function buildSkillMarkdown(input: {
  readonly slug: string;
  readonly displayName: string;
  readonly description: string;
  readonly instructions: string;
}): string {
  const safeName = input.slug.trim();
  const safeDesc = input.description.replace(/\r?\n/g, " ").replace(/"/g, '\\"').trim();
  const safeTitle = input.displayName.trim() || safeName;
  const body = input.instructions.trim();

  const frontmatterLines = [
    "---",
    `name: ${safeName}`,
    ...(safeDesc.length > 0 ? [`description: "${safeDesc}"`] : []),
    "---",
  ];

  return `${frontmatterLines.join("\n")}\n\n# ${safeTitle}\n\n${body}\n`;
}

/** Resolves a managed skill's ownership kind, with a fallback for older servers or fixtures. */
export function resolveManagedSkillSourceKind(
  skill: Pick<ManagedSkillSummary, "origin" | "pluginId" | "slug" | "sourceKind">,
): ManagedSkillSourceKind {
  if (skill.sourceKind !== undefined) return skill.sourceKind;
  if (skill.pluginId !== undefined) return "plugin";
  if (skill.origin === "anywork") {
    return skill.slug.startsWith("office-") ? "office" : "bundled";
  }
  return "managed";
}

/** Builds a conversational composer prompt backed by the bundled `$install-skill` workflow. */
export function buildInstallSkillPrompt(input: {
  readonly source: string;
  readonly scope: ManagedSkillScope;
  readonly spaceRoot?: string | null | undefined;
  readonly spaceName?: string | null | undefined;
}): string {
  const source = input.source.trim();
  const scopeNote =
    input.scope === "space" && input.spaceRoot?.trim()
      ? input.spaceName?.trim()
        ? `project "${input.spaceName.trim()}" (${input.spaceRoot.trim()}/.agents/skills)`
        : `project (${input.spaceRoot.trim()}/.agents/skills)`
      : "global (~/.agents/skills)";
  if (source.length === 0) {
    return `$${INSTALL_SKILL_SLUG} `;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- prompt text sent to the agent for $install-skill
  return `$${INSTALL_SKILL_SLUG} Install and configure the skill from: ${source}\nTarget scope: ${scopeNote}`;
}

const SCOPE_SORT_ORDER: Readonly<Record<SkillScopeBucket, number>> = {
  space: 0,
  personal: 1,
  provider: 2,
};

const SOURCE_KIND_PRIORITY: Readonly<Record<ProviderSkillSourceKind, number>> = {
  project: 0,
  repo: 1,
  personal: 2,
  system: 3,
  app: 4,
  other: 5,
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function normalizeFsPath(rawPath: string): string {
  return rawPath.replaceAll("\\", "/").replace(/\/+$/, "");
}

function stripSkillFilename(normalizedPath: string): string {
  return normalizedPath.replace(/\/skill(?:\.disabled)?\.md(?:\.disabled)?$/i, "");
}

function extractSpaceRootFromSkillPath(normalizedPath: string): string | null {
  const match = /^(.+?)\/\.(?:agents|claude|codex|cursor)\/skills(?:\/|$)/i.exec(normalizedPath);
  return match?.[1] ?? null;
}

function mergeSkillMetadata(
  current: ServerProviderSkill,
  candidate: ServerProviderSkill,
): ServerProviderSkill {
  const pickText = (a: string | undefined, b: string | undefined): string | undefined => {
    const aTrim = a?.trim();
    const bTrim = b?.trim();
    if (aTrim && bTrim) return aTrim.length >= bTrim.length ? a : b;
    return aTrim ? a : bTrim ? b : undefined;
  };
  const description = pickText(current.description, candidate.description);
  const shortDescription = pickText(current.shortDescription, candidate.shortDescription);
  const displayName = pickText(current.displayName, candidate.displayName);
  const icon = current.icon ?? candidate.icon;
  const brandColor = current.brandColor ?? candidate.brandColor;
  const iconPath = current.iconPath ?? candidate.iconPath;
  const iconUrl = current.iconUrl ?? candidate.iconUrl;
  return {
    ...current,
    ...(displayName !== undefined ? { displayName } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(shortDescription !== undefined ? { shortDescription } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(brandColor !== undefined ? { brandColor } : {}),
    ...(iconPath !== undefined ? { iconPath } : {}),
    ...(iconUrl !== undefined ? { iconUrl } : {}),
  };
}

function matchManagedSkillIndex(input: {
  readonly rawSkill: ServerProviderSkill;
  readonly normalizedName: string;
  readonly scopeBucket: SkillScopeBucket;
  readonly managedEntries: ReadonlyArray<{
    readonly index: number;
    readonly skill: ManagedSkillSummary;
    readonly normalizedSlug: string;
    readonly normalizedSpaceRoot: string | null;
    readonly knownDirs: ReadonlySet<string>;
  }>;
}): number | null {
  const normalizedPath = normalizeFsPath(input.rawSkill.path);
  const skillDir = stripSkillFilename(normalizedPath);

  // Provider-exclusive built-in/plugin skills are never folded into AnyWork or user-managed slots.
  if (input.scopeBucket === "provider") return null;

  // 1. Exact source or projection path match is authoritative (including AnyWork bundled skills).
  for (const entry of input.managedEntries) {
    if (entry.knownDirs.has(skillDir)) {
      return entry.index;
    }
  }

  // 2. Fallback to slug match for user-managed skills only so custom user-owned copies sharing a
  // bundled AnyWork slug (e.g. a custom ~/.claude/skills/office-docx without managed marker) stay
  // visible under user-installed skills.
  const sameSlug = input.managedEntries.filter(
    (entry) => entry.skill.origin !== "anywork" && entry.normalizedSlug === input.normalizedName,
  );
  if (sameSlug.length === 0) return null;

  const detectedSpaceRoot = extractSpaceRootFromSkillPath(normalizedPath);
  if (detectedSpaceRoot !== null) {
    const exactSpaceMatch = sameSlug.find(
      (entry) =>
        entry.skill.scope === "space" &&
        entry.normalizedSpaceRoot !== null &&
        (entry.normalizedSpaceRoot === detectedSpaceRoot ||
          detectedSpaceRoot.startsWith(`${entry.normalizedSpaceRoot}/`)),
    );
    if (exactSpaceMatch) return exactSpaceMatch.index;
  }

  const sameScope = sameSlug.filter((entry) =>
    entry.skill.scope === "space"
      ? input.scopeBucket === "space"
      : input.scopeBucket === "personal",
  );
  if (sameScope.length === 1) return sameScope[0]!.index;
  if (sameSlug.length === 1 && input.scopeBucket !== "space") {
    return sameSlug[0]!.index;
  }
  return null;
}

function groupProviderExclusiveSkills(
  skills: ReadonlyArray<ReconciledDiscoveredSkill>,
): ReconciledProviderSkillGroup[] {
  const byProvider = new Map<
    string,
    {
      readonly key: string;
      readonly provider: ReconciledProviderRef;
      readonly skills: Array<ReconciledDiscoveredSkill>;
    }
  >();
  for (const entry of skills) {
    const owner = entry.exclusiveProvider ?? entry.primaryProvider;
    const key = `${owner.environmentId}:${owner.providerInstanceId}`;
    const existing = byProvider.get(key);
    if (existing) {
      existing.skills.push(entry);
    } else {
      byProvider.set(key, { key, provider: owner, skills: [entry] });
    }
  }
  return [...byProvider.values()]
    .map((group) => ({
      key: group.key,
      provider: group.provider,
      skills: [...group.skills].sort(
        (left, right) =>
          collator.compare(
            humanizeSkillDisplayName(left.skill),
            humanizeSkillDisplayName(right.skill),
          ) || collator.compare(left.skill.name, right.skill.name),
      ),
    }))
    .sort(
      (left, right) =>
        collator.compare(left.provider.providerDisplayName, right.provider.providerDisplayName) ||
        collator.compare(left.provider.providerInstanceId, right.provider.providerInstanceId),
    );
}

/**
 * Separates skills into three ownership buckets:
 * 1. AnyWork-provided bundled skills (`anywork`)
 * 2. User-installed skills (`userManaged` + `userDiscovered`)
 * 3. Provider-exclusive built-in/plugin skills kept isolated per provider (`providerExclusiveGroups`)
 */
export function reconcileCustomizeSkills(input: {
  readonly managedSkills: ReadonlyArray<ManagedSkillSummary>;
  readonly environments: ReadonlyArray<CustomizeSkillProviderSource>;
  readonly managedEnvironmentId?: EnvironmentId | null | undefined;
  readonly resolveProviderDisplayName: (provider: ServerProvider) => string;
}): ReconciledCustomizeSkills {
  const managedEntries = input.managedSkills.map((skill, index) => {
    const knownDirs = new Set<string>([
      stripSkillFilename(normalizeFsPath(skill.filePath)),
      ...skill.projectedPaths.map((projected) => stripSkillFilename(normalizeFsPath(projected))),
    ]);
    return {
      index,
      skill,
      normalizedSlug: skill.slug.trim().toLowerCase(),
      normalizedSpaceRoot: skill.spaceRoot ? normalizeFsPath(skill.spaceRoot) : null,
      knownDirs,
    };
  });

  const managedProviderMaps = input.managedSkills.map(
    () => new Map<string, ReconciledProviderRef>(),
  );
  const discoveredByKey = new Map<
    string,
    {
      readonly id: string;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly normalizedName: string;
      readonly scopeBucket: SkillScopeBucket;
      sourceKind: ProviderSkillSourceKind;
      skill: ServerProviderSkill;
      primaryProvider: ReconciledProviderRef;
      readonly providerMap: Map<string, ReconciledProviderRef>;
      readonly pathSet: Set<string>;
      readonly exclusiveProvider: ReconciledProviderRef | null;
    }
  >();

  for (const environment of input.environments) {
    const canMatchManaged =
      input.managedEnvironmentId == null ||
      input.managedEnvironmentId === environment.environmentId;

    for (const provider of environment.providers) {
      if (isInternalDevProvider(provider)) continue;
      const providerDisplayName = input.resolveProviderDisplayName(provider);
      const rawSkills: ServerProviderSkill[] = [
        ...(provider.skills ?? []),
        ...(provider.workspaceSnapshots ?? []).flatMap((snapshot) => snapshot.skills ?? []),
      ];

      for (const rawSkill of rawSkills) {
        if (!isProviderSkillUserInvocable(rawSkill)) continue;
        const normalizedName = rawSkill.name.trim().toLowerCase();
        if (!normalizedName) continue;

        const sourceKind = resolveProviderSkillSourceKind(rawSkill);
        const scopeBucket = normalizeSkillScopeBucket(sourceKind);
        const providerRef: ReconciledProviderRef = {
          environmentId: environment.environmentId,
          environmentLabel: environment.environmentLabel,
          providerInstanceId: provider.instanceId,
          providerDriver: provider.driver,
          providerDisplayName,
          path: rawSkill.path,
        };
        const providerKey = `${environment.environmentId}:${provider.instanceId}`;

        if (canMatchManaged && managedEntries.length > 0) {
          const matchedIndex = matchManagedSkillIndex({
            rawSkill,
            normalizedName,
            scopeBucket,
            managedEntries,
          });
          if (matchedIndex !== null) {
            const targetMap = managedProviderMaps[matchedIndex]!;
            if (!targetMap.has(providerKey)) {
              targetMap.set(providerKey, providerRef);
            }
            continue;
          }
        }

        const dedupeKey =
          scopeBucket === "provider"
            ? `${environment.environmentId}:provider:${provider.instanceId}:${normalizedName}`
            : `${environment.environmentId}:${scopeBucket}:${
                scopeBucket === "space"
                  ? (extractSpaceRootFromSkillPath(normalizeFsPath(rawSkill.path)) ?? "space")
                  : scopeBucket
              }:${normalizedName}`;
        const existing = discoveredByKey.get(dedupeKey);
        if (existing) {
          if (!existing.providerMap.has(providerKey)) {
            existing.providerMap.set(providerKey, providerRef);
          }
          existing.pathSet.add(rawSkill.path);
          existing.skill = mergeSkillMetadata(existing.skill, rawSkill);
          if (SOURCE_KIND_PRIORITY[sourceKind] < SOURCE_KIND_PRIORITY[existing.sourceKind]) {
            existing.sourceKind = sourceKind;
            existing.primaryProvider = providerRef;
          }
        } else {
          const providerMap = new Map<string, ReconciledProviderRef>([[providerKey, providerRef]]);
          discoveredByKey.set(dedupeKey, {
            id: dedupeKey,
            environmentId: environment.environmentId,
            environmentLabel: environment.environmentLabel,
            normalizedName,
            scopeBucket,
            sourceKind,
            skill: rawSkill,
            primaryProvider: providerRef,
            providerMap,
            pathSet: new Set([rawSkill.path]),
            exclusiveProvider: scopeBucket === "provider" ? providerRef : null,
          });
        }
      }
    }
  }

  const allManaged: ReconciledManagedSkill[] = input.managedSkills.map((skill, index) => {
    const syncedProviders = [...managedProviderMaps[index]!.values()].sort((left, right) =>
      collator.compare(left.providerDisplayName, right.providerDisplayName),
    );
    return { skill, syncedProviders };
  });

  const anywork = allManaged
    .filter((entry) => entry.skill.origin === "anywork")
    .sort((left, right) => collator.compare(left.skill.displayName, right.skill.displayName));

  const userManaged = allManaged
    .filter((entry) => entry.skill.origin !== "anywork")
    .sort((left, right) => {
      const scopeDiff =
        (left.skill.scope === "space" ? 0 : 1) - (right.skill.scope === "space" ? 0 : 1);
      if (scopeDiff !== 0) return scopeDiff;
      return collator.compare(left.skill.displayName, right.skill.displayName);
    });

  const userDiscovered: ReconciledDiscoveredSkill[] = [];
  const providerExclusive: ReconciledDiscoveredSkill[] = [];
  for (const entry of discoveredByKey.values()) {
    const providers = [...entry.providerMap.values()].sort((left, right) =>
      collator.compare(left.providerDisplayName, right.providerDisplayName),
    );
    const reconciled: ReconciledDiscoveredSkill = {
      id: entry.id,
      environmentId: entry.environmentId,
      environmentLabel: entry.environmentLabel,
      normalizedName: entry.normalizedName,
      scopeBucket: entry.scopeBucket,
      sourceKind: entry.sourceKind,
      skill: entry.skill,
      primaryProvider: entry.primaryProvider,
      providers,
      paths: [...entry.pathSet],
      exclusiveProvider: entry.exclusiveProvider,
    };
    if (entry.scopeBucket === "provider") {
      providerExclusive.push(reconciled);
    } else {
      userDiscovered.push(reconciled);
    }
  }

  userDiscovered.sort((left, right) => {
    const scopeDiff = SCOPE_SORT_ORDER[left.scopeBucket] - SCOPE_SORT_ORDER[right.scopeBucket];
    if (scopeDiff !== 0) return scopeDiff;
    return collator.compare(left.skill.name, right.skill.name);
  });

  const providerExclusiveGroups = groupProviderExclusiveSkills(providerExclusive);
  const sortedProviderExclusive = providerExclusiveGroups.flatMap((group) => group.skills);

  const providerNameSet = new Set<string>();
  for (const item of allManaged) {
    for (const provider of item.syncedProviders) {
      providerNameSet.add(provider.providerDisplayName);
    }
  }
  for (const item of userDiscovered) {
    for (const provider of item.providers) {
      providerNameSet.add(provider.providerDisplayName);
    }
  }
  for (const item of sortedProviderExclusive) {
    for (const provider of item.providers) {
      providerNameSet.add(provider.providerDisplayName);
    }
  }
  const providerDisplayNames = [...providerNameSet].sort((left, right) =>
    collator.compare(left, right),
  );

  const userCount = userManaged.length + userDiscovered.length;
  const scopeCounts: Record<SkillScopeFilter, number> = {
    all: anywork.length + userCount + sortedProviderExclusive.length,
    anywork: anywork.length,
    user: userCount,
  };

  return {
    anywork,
    userManaged,
    userDiscovered,
    providerExclusive: sortedProviderExclusive,
    providerExclusiveGroups,
    providerDisplayNames,
    scopeCounts,
  };
}

function matchesManagedSkillFilter(
  entry: ReconciledManagedSkill,
  providerDisplayName: string | null,
  normalizedQuery: string,
): boolean {
  if (
    providerDisplayName !== null &&
    !entry.syncedProviders.some((provider) => provider.providerDisplayName === providerDisplayName)
  ) {
    return false;
  }
  if (normalizedQuery.length > 0) {
    const haystack = [
      entry.skill.slug,
      entry.skill.displayName,
      entry.skill.description,
      entry.skill.pluginId ?? "",
      ...entry.syncedProviders.map((provider) => provider.providerDisplayName),
    ]
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(normalizedQuery)) return false;
  }
  return true;
}

function matchesDiscoveredSkillFilter(
  entry: ReconciledDiscoveredSkill,
  providerDisplayName: string | null,
  normalizedQuery: string,
): boolean {
  if (
    providerDisplayName !== null &&
    !entry.providers.some((provider) => provider.providerDisplayName === providerDisplayName)
  ) {
    return false;
  }
  if (normalizedQuery.length > 0) {
    const haystack = [
      entry.skill.name,
      entry.skill.displayName ?? "",
      entry.skill.shortDescription ?? "",
      entry.skill.description ?? "",
      ...entry.paths,
      ...entry.providers.map((provider) => provider.providerDisplayName),
    ]
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(normalizedQuery)) return false;
  }
  return true;
}

export function filterCustomizeSkills(
  reconciled: Pick<
    ReconciledCustomizeSkills,
    "anywork" | "userManaged" | "userDiscovered" | "providerExclusive"
  >,
  options: {
    readonly scope: SkillScopeFilter;
    readonly providerDisplayName: string | null;
    readonly query: string;
  },
): FilteredCustomizeSkills {
  const normalizedQuery = options.query.trim().toLowerCase();

  const anywork =
    options.scope === "all" || options.scope === "anywork"
      ? reconciled.anywork.filter((entry) =>
          matchesManagedSkillFilter(entry, options.providerDisplayName, normalizedQuery),
        )
      : [];

  const userManaged =
    options.scope === "all" || options.scope === "user"
      ? reconciled.userManaged.filter((entry) =>
          matchesManagedSkillFilter(entry, options.providerDisplayName, normalizedQuery),
        )
      : [];

  const userDiscovered =
    options.scope === "all" || options.scope === "user"
      ? reconciled.userDiscovered.filter((entry) =>
          matchesDiscoveredSkillFilter(entry, options.providerDisplayName, normalizedQuery),
        )
      : [];

  const includeProviderExclusive =
    options.scope === "all" && (options.providerDisplayName !== null || normalizedQuery.length > 0);
  const providerExclusive = includeProviderExclusive
    ? reconciled.providerExclusive.filter((entry) =>
        matchesDiscoveredSkillFilter(entry, options.providerDisplayName, normalizedQuery),
      )
    : [];

  const providerExclusiveGroups = groupProviderExclusiveSkills(providerExclusive);

  return {
    anywork,
    userManaged,
    userDiscovered,
    providerExclusive,
    providerExclusiveGroups,
    totalCount:
      anywork.length + userManaged.length + userDiscovered.length + providerExclusive.length,
  };
}

function isProviderReadyForSkill(provider: ServerProvider): boolean {
  if (!provider.enabled || provider.availability === "unavailable") return false;
  if (provider.status === "ready") return true;
  if (provider.status === "warning") {
    return (
      provider.modelsRetained === true ||
      (provider.installed && provider.auth.status === "authenticated" && provider.models.length > 0)
    );
  }
  return false;
}

function resolveDefaultSkillModelSelection(
  provider: ServerProvider,
  preferredSelection?: ModelSelection | null,
): ModelSelection | null {
  if (preferredSelection && preferredSelection.instanceId === provider.instanceId) {
    return preferredSelection;
  }
  const slug =
    provider.models.find((model) => model.isDefault && !model.isCustom)?.slug ??
    provider.models.find((model) => !model.isCustom)?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  return slug ? { instanceId: provider.instanceId, model: slug } : null;
}

/**
 * Picks the target `ModelSelection` when launching a skill from Customize:
 * - Provider-exclusive skills always pin to their owning provider instance (or report unavailable).
 * - Shared skills keep `currentProviderInstanceId` when supported, otherwise switch to the first
 *   ready supporting provider so the launched chat can actually execute the skill.
 */
export function resolveSkillLaunchModelSelection(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly exclusiveProviderInstanceId?: ProviderInstanceId | null;
  readonly supportedProviderInstanceIds?: ReadonlyArray<ProviderInstanceId>;
  readonly currentProviderInstanceId?: ProviderInstanceId | null;
  readonly preferredByProvider?: Readonly<Record<string, ModelSelection | undefined>>;
}): {
  readonly modelSelection: ModelSelection | null;
  readonly unavailableExclusiveProvider: boolean;
} {
  if (input.exclusiveProviderInstanceId != null) {
    const owner = input.providers.find(
      (provider) => provider.instanceId === input.exclusiveProviderInstanceId,
    );
    if (!owner || !isProviderReadyForSkill(owner)) {
      return { modelSelection: null, unavailableExclusiveProvider: true };
    }
    const modelSelection = resolveDefaultSkillModelSelection(
      owner,
      input.preferredByProvider?.[owner.instanceId] ?? null,
    );
    return {
      modelSelection,
      unavailableExclusiveProvider: modelSelection === null,
    };
  }

  const supported = input.supportedProviderInstanceIds ?? [];
  if (
    supported.length === 0 ||
    (input.currentProviderInstanceId != null && supported.includes(input.currentProviderInstanceId))
  ) {
    return { modelSelection: null, unavailableExclusiveProvider: false };
  }

  const firstReady = supported
    .map((id) => input.providers.find((provider) => provider.instanceId === id))
    .find(
      (provider): provider is ServerProvider =>
        provider !== undefined && isProviderReadyForSkill(provider),
    );
  if (!firstReady) {
    return { modelSelection: null, unavailableExclusiveProvider: false };
  }
  return {
    modelSelection: resolveDefaultSkillModelSelection(
      firstReady,
      input.preferredByProvider?.[firstReady.instanceId] ?? null,
    ),
    unavailableExclusiveProvider: false,
  };
}

export const SKILL_GROUP_AUTO_COLLAPSE_THRESHOLD = 6;

export interface AppliedSkillGroup<T> {
  readonly name: string;
  readonly items: ReadonlyArray<T>;
}

export interface AppliedSkillGroups<T> {
  readonly ungrouped: ReadonlyArray<T>;
  readonly groups: ReadonlyArray<AppliedSkillGroup<T>>;
}

/** Partitions skills using saved AI groups, keeping unclassified skills in `ungrouped` first. */
export function applySkillGroups<T>(
  items: ReadonlyArray<T>,
  getKey: (item: T) => string,
  catalog: SkillGroupCatalog | null | undefined,
  options?: { readonly minGroupSize?: number },
): AppliedSkillGroups<T> {
  if (!catalog || catalog.groups.length === 0 || items.length === 0) {
    return { ungrouped: items, groups: [] };
  }
  const minGroupSize = options?.minGroupSize ?? 2;
  const keyToGroupIndex = new Map<string, number>();
  catalog.groups.forEach((group, groupIndex) => {
    for (const key of group.skillKeys) {
      if (!keyToGroupIndex.has(key)) {
        keyToGroupIndex.set(key, groupIndex);
      }
    }
  });

  const buckets = new Map<number, Array<T>>();
  const ungrouped: Array<T> = [];
  for (const item of items) {
    const groupIndex = keyToGroupIndex.get(getKey(item));
    if (groupIndex === undefined) {
      ungrouped.push(item);
      continue;
    }
    let list = buckets.get(groupIndex);
    if (!list) {
      list = [];
      buckets.set(groupIndex, list);
    }
    list.push(item);
  }

  const groups: Array<AppliedSkillGroup<T>> = [];
  catalog.groups.forEach((group, groupIndex) => {
    const matched = buckets.get(groupIndex);
    if (!matched || matched.length === 0) return;
    if (matched.length < minGroupSize) {
      ungrouped.push(...matched);
      return;
    }
    groups.push({ name: group.name, items: matched });
  });

  return { ungrouped, groups };
}
