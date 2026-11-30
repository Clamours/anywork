import type {
  EnvironmentId,
  ManagedSkillSummary,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderSkill,
} from "@t3tools/contracts";

import {
  isProviderSkillUserInvocable,
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "./providerSkills.ts";

export const CUSTOMIZE_TABS = ["connectors", "skills"] as const;
export type CustomizeTab = (typeof CUSTOMIZE_TABS)[number];

export type SkillScopeFilter = "all" | "space" | "personal" | "builtin";
export type SkillScopeBucket = Exclude<SkillScopeFilter, "all">;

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
}

export interface ReconciledCustomizeSkills {
  readonly managed: ReadonlyArray<ReconciledManagedSkill>;
  readonly discovered: ReadonlyArray<ReconciledDiscoveredSkill>;
  readonly providerDisplayNames: ReadonlyArray<string>;
  readonly scopeCounts: Readonly<Record<SkillScopeFilter, number>>;
}

export interface FilteredCustomizeSkills {
  readonly managed: ReadonlyArray<ReconciledManagedSkill>;
  readonly discovered: ReadonlyArray<ReconciledDiscoveredSkill>;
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

export function isInternalDevProvider(provider: {
  readonly driver: string;
  readonly instanceId: string;
}): boolean {
  return provider.driver === "replay" || provider.instanceId === "devReplay";
}

export function normalizeSkillScopeBucket(sourceKind: ProviderSkillSourceKind): SkillScopeBucket {
  if (sourceKind === "repo" || sourceKind === "project") return "space";
  if (sourceKind === "personal") return "personal";
  return "builtin";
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

const SCOPE_SORT_ORDER: Readonly<Record<SkillScopeBucket, number>> = {
  space: 0,
  personal: 1,
  builtin: 2,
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
  return normalizedPath.replace(/\/skill\.md(?:\.disabled)?$/i, "");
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

  // 1. Exact source or projection path match is authoritative.
  for (const entry of input.managedEntries) {
    if (entry.knownDirs.has(skillDir)) {
      return entry.index;
    }
  }

  // 2. Fallback to slug match scoped cleanly so unrelated project skills do not collide.
  const sameSlug = input.managedEntries.filter(
    (entry) => entry.normalizedSlug === input.normalizedName,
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
      : input.scopeBucket === "personal" || input.scopeBucket === "builtin",
  );
  if (sameScope.length === 1) return sameScope[0]!.index;
  if (sameSlug.length === 1 && input.scopeBucket !== "space") {
    return sameSlug[0]!.index;
  }
  return null;
}

/** Folds managed skill projections out of discovered skills and merges cross-provider duplicates. */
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

        const spaceGroup =
          scopeBucket === "space"
            ? (extractSpaceRootFromSkillPath(normalizeFsPath(rawSkill.path)) ?? "space")
            : scopeBucket;
        const dedupeKey = `${environment.environmentId}:${scopeBucket}:${spaceGroup}:${normalizedName}`;
        const existing = discoveredByKey.get(dedupeKey);
        if (existing) {
          if (!existing.providerMap.has(providerKey)) {
            existing.providerMap.set(providerKey, providerRef);
          }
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
          });
        }
      }
    }
  }

  const managed: ReconciledManagedSkill[] = input.managedSkills.map((skill, index) => {
    const syncedProviders = [...managedProviderMaps[index]!.values()].sort((left, right) =>
      collator.compare(left.providerDisplayName, right.providerDisplayName),
    );
    return { skill, syncedProviders };
  });
  managed.sort((left, right) => {
    const scopeDiff =
      (left.skill.scope === "space" ? 0 : 1) - (right.skill.scope === "space" ? 0 : 1);
    if (scopeDiff !== 0) return scopeDiff;
    return collator.compare(left.skill.displayName, right.skill.displayName);
  });

  const discovered: ReconciledDiscoveredSkill[] = [...discoveredByKey.values()].map((entry) => {
    const providers = [...entry.providerMap.values()].sort((left, right) =>
      collator.compare(left.providerDisplayName, right.providerDisplayName),
    );
    return {
      id: entry.id,
      environmentId: entry.environmentId,
      environmentLabel: entry.environmentLabel,
      normalizedName: entry.normalizedName,
      scopeBucket: entry.scopeBucket,
      sourceKind: entry.sourceKind,
      skill: entry.skill,
      primaryProvider: entry.primaryProvider,
      providers,
    };
  });
  discovered.sort((left, right) => {
    const scopeDiff = SCOPE_SORT_ORDER[left.scopeBucket] - SCOPE_SORT_ORDER[right.scopeBucket];
    if (scopeDiff !== 0) return scopeDiff;
    return collator.compare(left.skill.name, right.skill.name);
  });

  const providerNameSet = new Set<string>();
  for (const item of managed) {
    for (const provider of item.syncedProviders) {
      providerNameSet.add(provider.providerDisplayName);
    }
  }
  for (const item of discovered) {
    for (const provider of item.providers) {
      providerNameSet.add(provider.providerDisplayName);
    }
  }
  const providerDisplayNames = [...providerNameSet].sort((left, right) =>
    collator.compare(left, right),
  );

  const scopeCounts: Record<SkillScopeFilter, number> = {
    all: managed.length + discovered.length,
    space:
      managed.filter((item) => item.skill.scope === "space").length +
      discovered.filter((item) => item.scopeBucket === "space").length,
    personal:
      managed.filter((item) => item.skill.scope === "personal").length +
      discovered.filter((item) => item.scopeBucket === "personal").length,
    builtin: discovered.filter((item) => item.scopeBucket === "builtin").length,
  };

  return {
    managed,
    discovered,
    providerDisplayNames,
    scopeCounts,
  };
}

export function filterCustomizeSkills(
  reconciled: Pick<ReconciledCustomizeSkills, "managed" | "discovered">,
  options: {
    readonly scope: SkillScopeFilter;
    readonly providerDisplayName: string | null;
    readonly query: string;
  },
): FilteredCustomizeSkills {
  const normalizedQuery = options.query.trim().toLowerCase();

  const managed = reconciled.managed.filter((entry) => {
    if (options.scope === "space" && entry.skill.scope !== "space") return false;
    if (options.scope === "personal" && entry.skill.scope !== "personal") return false;
    if (options.scope === "builtin") return false;
    if (
      options.providerDisplayName !== null &&
      !entry.syncedProviders.some(
        (provider) => provider.providerDisplayName === options.providerDisplayName,
      )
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
  });

  const discovered = reconciled.discovered.filter((entry) => {
    if (options.scope !== "all" && entry.scopeBucket !== options.scope) return false;
    if (
      options.providerDisplayName !== null &&
      !entry.providers.some(
        (provider) => provider.providerDisplayName === options.providerDisplayName,
      )
    ) {
      return false;
    }
    if (normalizedQuery.length > 0) {
      const haystack = [
        entry.skill.name,
        entry.skill.displayName ?? "",
        entry.skill.shortDescription ?? "",
        entry.skill.description ?? "",
        entry.skill.path,
        ...entry.providers.map((provider) => provider.providerDisplayName),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  return {
    managed,
    discovered,
    totalCount: managed.length + discovered.length,
  };
}
