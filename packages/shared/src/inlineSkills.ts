import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderSkill,
} from "@t3tools/contracts";

import { composerMathRanges } from "./composerInlineTokens.ts";

export type InlineSkill = Pick<ServerProviderSkill, "name" | "displayName">;
export type ProviderSkillSourceKind = "app" | "repo" | "project" | "personal" | "system" | "other";

export function formatProviderSkillDisplayName(
  skill: Pick<ServerProviderSkill, "name"> & { readonly displayName?: string | null | undefined },
): string {
  return skill.displayName?.trim() || skill.name;
}

function normalizePathSeparators(pathValue: string): string {
  return pathValue.replaceAll("\\", "/");
}

const PROVIDER_APP_SKILL_PATH_SEGMENTS = [
  "/.codex/plugins/",
  "/.agents/plugins/",
  "/.claude/plugins/",
  "/.codex/.tmp/bundled-marketplaces/",
  "/codex-runtimes/",
] as const;

const PROVIDER_SYSTEM_SKILL_PATH_SEGMENTS = [
  "/.codex/skills/.system/",
  "/.cursor/skills-cursor/",
  "/.grok/bundled/",
] as const;

export function resolveProviderSkillSourceKind(
  skill: Pick<ServerProviderSkill, "path" | "scope">,
): ProviderSkillSourceKind {
  const normalizedPath = normalizePathSeparators(skill.path);
  const lowerPath = normalizedPath.toLowerCase();
  if (
    lowerPath.startsWith("acp://skill/") ||
    PROVIDER_APP_SKILL_PATH_SEGMENTS.some((segment) => lowerPath.includes(segment))
  ) {
    return "app";
  }
  if (
    lowerPath.startsWith("/builtin/") ||
    PROVIDER_SYSTEM_SKILL_PATH_SEGMENTS.some((segment) => lowerPath.includes(segment))
  ) {
    return "system";
  }

  const normalizedScope = skill.scope?.trim().toLowerCase();
  switch (normalizedScope) {
    case "repo":
    case "repository":
      return "repo";
    case "project":
    case "workspace":
    case "local":
      return "project";
    case "user":
    case "personal":
      return "personal";
    case "system":
    case "bundled":
    case "builtin":
    case "built-in":
      return "system";
    case "app":
    case "plugin":
    case "agent":
      return "app";
    case undefined:
    case "":
      return "other";
    default:
      return "other";
  }
}

/** True for provider-owned built-in/plugin skills that cannot be executed by other providers. */
export function isProviderExclusiveSkill(
  skill: Pick<ServerProviderSkill, "path" | "scope">,
): boolean {
  const kind = resolveProviderSkillSourceKind(skill);
  return kind === "app" || kind === "system";
}

const SKILL_TOKEN_REGEX =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/gu;
const LEADING_SLASH_SKILL_REGEX =
  /^\s*\/(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/u;

export function* matchInlineSkills<Skill extends InlineSkill>(
  text: string,
  skills: readonly Skill[],
) {
  const byName = new Map<string, Skill | undefined>();
  for (const match of text.matchAll(SKILL_TOKEN_REGEX)) {
    const name = match[2] ?? "";
    if (!byName.has(name)) {
      byName.set(
        name,
        skills.find((candidate) => candidate.name === name),
      );
    }
    const skill = byName.get(name);
    if (!skill) continue;
    const start = match.index + (match[1]?.length ?? 0);
    yield { start, end: match.index + match[0].length, skill, rawText: `$${name}` };
  }
}

export interface ProviderExclusiveSkillOwner {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
}

export interface ProviderExclusiveSkillConflict {
  readonly skillName: string;
  readonly trigger: "mention" | "slash";
  readonly ownerProviders: ReadonlyArray<ProviderExclusiveSkillOwner>;
}

type ProviderSkillCatalogEntry = Pick<
  ServerProvider,
  "instanceId" | "driver" | "displayName" | "enabled" | "skills" | "slashCommands"
> & {
  readonly workspaceSnapshots?: ReadonlyArray<{
    readonly cwd: string;
    readonly skills: ReadonlyArray<ServerProviderSkill>;
    readonly slashCommands: ReadonlyArray<{ readonly name: string }>;
  }>;
};

function isInternalDevProvider(provider: Pick<ServerProvider, "driver" | "instanceId">): boolean {
  return provider.driver === "replay" || provider.instanceId === "devReplay";
}

function skillsForProviderCwd(
  provider: ProviderSkillCatalogEntry,
  cwd: string | null | undefined,
): ReadonlyArray<ServerProviderSkill> {
  if (!cwd) return provider.skills;
  const snapshot = provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
  return snapshot ? snapshot.skills : provider.skills;
}

function slashCommandsForProviderCwd(
  provider: ProviderSkillCatalogEntry,
  cwd: string | null | undefined,
): ReadonlyArray<{ readonly name: string }> {
  if (!cwd) return provider.slashCommands;
  const snapshot = provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
  return snapshot ? snapshot.slashCommands : provider.slashCommands;
}

function isSkillAvailableOnProvider(skill: ServerProviderSkill): boolean {
  return skill.enabled && skill.userInvocable !== false;
}

/**
 * Returns the first referenced skill in `text` (`$name`, or a leading `/name` command)
 * that is unavailable on `targetProviderInstanceId` and belongs exclusively to another
 * provider's built-in/plugin catalog.
 */
export function findProviderExclusiveSkillConflict<P extends ProviderSkillCatalogEntry>(input: {
  readonly text: string;
  readonly targetProviderInstanceId: ProviderInstanceId;
  readonly providers: ReadonlyArray<P>;
  readonly cwd?: string | null | undefined;
  readonly resolveProviderDisplayName?: (provider: P) => string;
}): ProviderExclusiveSkillConflict | null {
  const candidates: Array<{
    readonly name: string;
    readonly normalizedName: string;
    readonly trigger: "mention" | "slash";
  }> = [];
  const seen = new Set<string>();

  const mathRanges = input.text.includes("$") ? composerMathRanges(input.text) : [];
  for (const match of input.text.matchAll(SKILL_TOKEN_REGEX)) {
    const name = match[2] ?? "";
    if (!name) continue;
    const start = match.index + (match[1]?.length ?? 0);
    const end = match.index + match[0].length;
    if (mathRanges.some((formula) => start < formula.end && end > formula.start)) {
      continue;
    }
    const normalizedName = name.toLowerCase();
    if (seen.has(`mention:${normalizedName}`)) continue;
    seen.add(`mention:${normalizedName}`);
    candidates.push({ name, normalizedName, trigger: "mention" });
  }

  const leadingSlash = LEADING_SLASH_SKILL_REGEX.exec(input.text);
  const slashName = leadingSlash?.[1] ?? "";
  if (slashName) {
    const normalizedName = slashName.toLowerCase();
    if (!seen.has(`mention:${normalizedName}`)) {
      candidates.push({ name: slashName, normalizedName, trigger: "slash" });
    }
  }

  if (candidates.length === 0) return null;

  const targetProvider = input.providers.find(
    (provider) => provider.instanceId === input.targetProviderInstanceId,
  );
  const targetSkillNames = new Set<string>();
  const targetSlashCommandNames = new Set<string>();
  if (targetProvider) {
    for (const skill of skillsForProviderCwd(targetProvider, input.cwd)) {
      if (isSkillAvailableOnProvider(skill)) {
        targetSkillNames.add(skill.name.trim().toLowerCase());
      }
    }
    for (const command of slashCommandsForProviderCwd(targetProvider, input.cwd)) {
      targetSlashCommandNames.add(command.name.trim().toLowerCase());
    }
  }

  const resolveLabel =
    input.resolveProviderDisplayName ??
    ((provider: P) => provider.displayName?.trim() || provider.instanceId);

  for (const candidate of candidates) {
    if (targetSkillNames.has(candidate.normalizedName)) continue;
    if (candidate.trigger === "slash" && targetSlashCommandNames.has(candidate.normalizedName)) {
      continue;
    }

    const ownerProviders: Array<ProviderExclusiveSkillOwner> = [];
    for (const provider of input.providers) {
      if (
        !provider.enabled ||
        isInternalDevProvider(provider) ||
        provider.instanceId === input.targetProviderInstanceId
      ) {
        continue;
      }
      const catalog = [
        ...skillsForProviderCwd(provider, input.cwd),
        ...(input.cwd ? provider.skills : []),
      ];
      const ownsExclusive = catalog.some(
        (skill) =>
          isSkillAvailableOnProvider(skill) &&
          isProviderExclusiveSkill(skill) &&
          skill.name.trim().toLowerCase() === candidate.normalizedName,
      );
      if (ownsExclusive) {
        ownerProviders.push({
          instanceId: provider.instanceId,
          driver: provider.driver,
          displayName: resolveLabel(provider),
        });
      }
    }

    if (ownerProviders.length > 0) {
      ownerProviders.sort((left, right) => left.displayName.localeCompare(right.displayName));
      return {
        skillName: candidate.name,
        trigger: candidate.trigger,
        ownerProviders,
      };
    }
  }

  return null;
}
