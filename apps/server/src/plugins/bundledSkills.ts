import { INSTALL_SKILL_SLUG } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const BUNDLED_CORE_SKILL_SLUGS = [INSTALL_SKILL_SLUG] as const;
export type BundledCoreSkillSlug = (typeof BUNDLED_CORE_SKILL_SLUGS)[number];

export interface BundledCoreSkillAsset {
  readonly slug: BundledCoreSkillSlug;
  readonly markdown: string;
}

const DisabledBundledSkillsRegistrySlice = Schema.fromJsonString(
  Schema.Struct({
    disabledBundledSkills: Schema.optional(Schema.Array(Schema.String)),
  }),
);
const decodeDisabledBundledSkillsSlice = Schema.decodeUnknownOption(
  DisabledBundledSkillsRegistrySlice,
);

/**
 * Reads `disabledBundledSkills` from `<stateDir>/plugins/registry.json` so other services
 * (such as `OfficeRuntimeService`) respect user toggles made in Customize -> Skills without
 * depending directly on `PluginManagerService`.
 */
export const readDisabledBundledSkillSlugs = Effect.fn("readDisabledBundledSkillSlugs")(function* (
  stateDir: string,
): Effect.fn.Return<ReadonlySet<string>, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const registryPath = path.join(stateDir, "plugins", "registry.json");
  const raw = yield* fileSystem
    .readFileString(registryPath)
    .pipe(Effect.orElseSucceed(() => undefined));
  if (raw === undefined) return new Set();
  const decoded = decodeDisabledBundledSkillsSlice(raw);
  if (Option.isNone(decoded)) return new Set();
  return new Set(decoded.value.disabledBundledSkills ?? []);
});

function buildInstallSkillMarkdown(): string {
  return `---
name: ${INSTALL_SKILL_SLUG}
description: "Install, configure, update, or evaluate third-party Agent Skills from GitHub repositories, URLs, or local archives inside AnyWork. Use whenever the user asks to install or set up a skill or checks whether a repo is a skill."
---

# Install Skill in AnyWork

Follow these repository- and host-safe conventions when installing or updating third-party Agent Skills in AnyWork.

## 1. Inspect Before Changing State
- Confirm the source actually provides a \`SKILL.md\` (typically \`skills/<slug>/SKILL.md\`, \`.agents/skills/<slug>/SKILL.md\`, or repo root \`SKILL.md\`). If it is an MCP server instead, install/verify its runtime dependencies and call \`t3_connector_propose\` (found via \`tool_search\`) so the user can approve and connect it in one click rather than manually filling out **Customize -> Connectors**.
- Read the repository's \`README\` / \`SKILL.md\` and dependency files (\`requirements.txt\`, \`pyproject.toml\`, \`package.json\`) to identify its official install method, optional extras, required system binaries, and API keys.
- Stage temporary clones or downloaded archives under \`$ANYWORK_SCRATCH_TMP_DIR\` (when set) or a temporary directory, and remove them when finished.

## 2. Canonical Install Paths (Single Source of Truth)
- **Global (all projects)**: \`~/.agents/skills/<slug>/\`
- **Project-only**: \`<project>/.agents/skills/<slug>/\`
- **Never** create symlinks or modify files inside AnyWork or T3 internal provider directories (\`~/.anywork/*/providers/\`, \`~/.t3/*/providers/\`, or \`$GEMINI_HOME/skills/\`). AnyWork automatically reconciles \`~/.agents/skills\` into Antigravity and Claude Code when a new session starts, and Codex, Cursor, OpenCode, and Pi scan it natively.
- **Never** copy or symlink skills into \`~/.codex/skills/\`.
- Do **not** symlink into \`~/.claude/skills/\` unless the user explicitly uses the standalone \`claude\` CLI outside AnyWork (note that \`~/.claude/skills/\` takes precedence over project \`.claude/skills/\`).
- Prefer keeping the skill's official update mechanism when practical (for example \`npx skills add\` or preserving upstream layout). **Never** overwrite an existing user-owned skill directory without explicit user confirmation.

## 3. Source Integrity & Mirrors
- Only fall back to an alternate Git mirror if the upstream repository's own docs list it as official, and verify the cloned commit SHA or release checksum against upstream.
- Ask the user before switching package managers to a third-party registry mirror (such as an alternate PyPI or npm index).
- Verification commands must fail loudly: **never** append \`|| true\` or suppress non-zero exit codes on integrity, diff, or commit-comparison checks. Abort installation if verification fails.

## 4. Runtime Dependencies
- **Never** install packages into or modify AnyWork's managed Office Python (\`$ANYWORK_OFFICE_PYTHON\`).
- Prefer isolated environments (\`uv\` or a per-skill \`venv\`) whenever the skill allows choosing the interpreter.
- If the skill requires bare \`python3\` or host-level tools, inspect which \`python3\` binaries exist on the machine and **ask the user before** passing \`--break-system-packages\`, mutating \`conda base\`, or installing into multiple Python environments.

## 5. Verify & Report Accurately
- Run any skill-provided integrity check or smoke test (\`--help\` / lightweight check). After Python installs, run \`python3 -m pip check\`.
- Inspect actual installed package versions (including transitive dependencies pulled in by loose \`>=\` specs) and report exact observed paths, versions, and commands; never guess from truncated output.
- If the new skill's description overlaps with an existing or bundled skill (such as \`office-pptx\`, \`office-docx\`, \`office-xlsx\`, or \`office-pdf\`), warn the user and mention they can invoke \`$<slug>\` explicitly or toggle the overlapping skill off in **Customize -> Skills**.
- Remind the user that newly installed skills take effect in a **new chat session**. Do not link directories outside the current workspace as previewable workspace file links.
`;
}

export function renderBundledCoreSkills(): ReadonlyArray<BundledCoreSkillAsset> {
  return [{ slug: INSTALL_SKILL_SLUG, markdown: buildInstallSkillMarkdown() }];
}
