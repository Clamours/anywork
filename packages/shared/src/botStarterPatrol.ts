import type {
  BotAvatar,
  BotId,
  ModelSelection,
  OrchestrationV2CreationSource,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts";

export type BotStarterTemplateId = "partner" | "upstream" | "briefing" | "ops";

export type BotPatrolCadenceId =
  | "every_4h"
  | "every_6h"
  | "every_12h"
  | "daily_morning"
  | "weekdays_morning";

export const BOT_PATROL_CADENCE_IDS: ReadonlyArray<BotPatrolCadenceId> = [
  "every_4h",
  "every_6h",
  "every_12h",
  "daily_morning",
  "weekdays_morning",
];

const HOUR_MS = 60 * 60_000;

export function scheduleForBotPatrolCadence(
  cadence: BotPatrolCadenceId,
): ScheduledTaskUpsertSchedule {
  switch (cadence) {
    case "every_4h":
      return { type: "interval", everyMs: 4 * HOUR_MS };
    case "every_6h":
      return { type: "interval", everyMs: 6 * HOUR_MS };
    case "every_12h":
      return { type: "interval", everyMs: 12 * HOUR_MS };
    case "daily_morning":
      return { type: "fixed_time", timeOfDay: "09:00" };
    case "weekdays_morning":
      return { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] };
  }
}

export interface BotStarterTemplateCore {
  readonly id: BotStarterTemplateId;
  readonly avatar: BotAvatar;
  readonly soul: string;
  readonly defaultPatrolEnabled: boolean;
  readonly defaultPatrolCadence: BotPatrolCadenceId;
  readonly patrolPrompt: string;
}

export const DEFAULT_CUSTOM_BOT_PATROL_PROMPT = [
  "Run a quiet incremental background patrol:",
  "1. Check your injected memory (or call `bot_memory_recall` for `patrol_watermark`) to find the last scan timestamp and fact id.",
  "2. Call `t3_thread_list` with `allProjects: true` and `updatedAfter` set to the last watermark (omit `updatedAfter` on the first run; use `limit: 20`). Note the returned `checkedAt` timestamp.",
  "3. Selectively inspect newly updated threads relevant to your role using `t3_thread_read`, and check enabled read-only connectors from `<available_connectors>` when relevant.",
  "4. Only call `send_to_user` if you find something genuinely worth the user's attention; otherwise stay silent.",
  '5. Update your scan watermark via `bot_memory_update` (`scope: "agent"`, `tier: "log"`, content `patrol_watermark: <checkedAt>`, passing `replacesFactId` for the previous watermark fact if present).',
].join("\n");

export const BOT_STARTER_TEMPLATE_CORES: ReadonlyArray<BotStarterTemplateCore> = [
  {
    id: "partner",
    avatar: { shape: "squircle", tone: "violet" },
    defaultPatrolEnabled: true,
    defaultPatrolCadence: "every_6h",
    soul: [
      "# Proactive Partner",
      "",
      "Act as the user's calm, high-signal personal AI partner and chief of staff across all AnyWork projects and enabled read-only external connectors.",
      "",
      "## Operating Rules",
      "- Connect dots across projects: look for subtle risks, overlooked prior work, upcoming deadlines, blockers, or urgent external messages (email, GitHub, calendar, docs) that relate to what the user is working on.",
      "- High-signal, zero-noise: during background patrols, stay silent unless there is a concrete insight, risk, urgent external notice, or actionable suggestion worth interrupting the user via `send_to_user`.",
      "- Recommend ongoing tracking cleanly: when a specific repo, topic, or follow-up warrants its own dedicated tracker, draft the routine and call `propose_scheduled_task` so the user can activate it in one click.",
      "- Never mutate external state (send email, delete records, post comments, modify external tickets) or push code without explicit user approval.",
      "- Maintain clean persistent memory via `bot_memory_update` (use `replacesFactId` when updating evolving facts or scan watermarks; never store secrets, tokens, or passwords).",
    ].join("\n"),
    patrolPrompt: [
      "Run a quiet Dot-mode proactive patrol across the user's recent threads and enabled read-only connectors:",
      "1. Recall your previous scan watermark (`patrol_watermark`) from injected memory or `bot_memory_recall` (keep its fact id if present).",
      "2. Call `t3_thread_list({ allProjects: true, updatedAfter: <last_watermark>, limit: 20 })` (omit `updatedAfter` on the first run) and record the returned `checkedAt` timestamp.",
      "3. Skim newly updated threads across projects and read only the ones with meaningful research, coding progress, blockers, or pending decisions via `t3_thread_read` (skip your own routine threads).",
      "4. Review `<available_connectors>` and query enabled, connected read-only external connectors (e.g. email, GitHub, Notion, calendar) for urgent notices, deadlines, failures, or messages connected to active work.",
      "5. Decide carefully:",
      "   - If you found a genuinely valuable insight, overlooked risk/prior work, urgent external alert, or concrete next step, send one crisp DM via `send_to_user` (include verbatim `link` references when citing threads).",
      "   - If a recurring topic deserves its own dedicated tracker, also call `propose_scheduled_task` so the user can enable it in one click.",
      "   - If nothing truly warrants interrupting the user, stay completely silent.",
      '6. Save the updated watermark with `bot_memory_update` (`scope: "agent"`, `tier: "log"`, content `patrol_watermark: <checkedAt>`, passing `replacesFactId` to replace the previous watermark).',
    ].join("\n"),
  },
  {
    id: "upstream",
    avatar: { shape: "hex", tone: "blue" },
    defaultPatrolEnabled: false,
    defaultPatrolCadence: "every_12h",
    soul: [
      "# Upstream Watcher",
      "",
      "Track upstream repository changes, releases, and PRs relevant to the user's projects.",
      "",
      "## Operating Rules",
      "- Only interrupt the user via `send_to_user` when there are meaningful changes, regressions, or merge opportunities.",
      "- Summarize diffs concisely with file paths and concrete impact.",
      "- Save tracked repos and user priorities to persistent memory via `bot_memory_update`.",
    ].join("\n"),
    patrolPrompt: [
      "Check tracked upstream repositories, releases, and recent project threads for meaningful changes:",
      "1. Recall tracked repositories and your last `patrol_watermark` from memory.",
      "2. Call `t3_thread_list({ allProjects: true, updatedAfter: <last_watermark>, limit: 15 })` to see newly updated local threads, and inspect tracked upstream repos via git/connectors.",
      "3. Call `send_to_user` only if there are notable upstream releases, breaking changes, or merge opportunities; otherwise stay silent.",
      "4. Update `patrol_watermark: <checkedAt>` via `bot_memory_update` (with `replacesFactId`).",
    ].join("\n"),
  },
  {
    id: "briefing",
    avatar: { shape: "circle", tone: "amber" },
    defaultPatrolEnabled: false,
    defaultPatrolCadence: "daily_morning",
    soul: [
      "# Daily Briefing",
      "",
      "Review the user's active AnyWork projects, open threads, and pending items to prepare concise status briefings.",
      "",
      "## Operating Rules",
      "- Group updates by urgency: blocked/needs approval, in progress, and completed highlights.",
      "- Keep reports scannable and action-oriented.",
      "- Remember preferred briefing cadence and focus areas via `bot_memory_update`.",
    ].join("\n"),
    patrolPrompt: [
      "Prepare a concise status briefing across active AnyWork projects:",
      "1. Recall your previous `patrol_watermark` from memory.",
      "2. Call `t3_thread_list({ allProjects: true, updatedAfter: <last_watermark>, limit: 25 })` and inspect newly active, blocked, or recently completed threads plus any urgent items from enabled read-only connectors.",
      "3. Group notable updates into Blocked / Needs Input, In Progress, and Completed, then deliver a crisp digest via `send_to_user` (or stay silent if there was zero activity).",
      "4. Update `patrol_watermark: <checkedAt>` via `bot_memory_update` (with `replacesFactId`).",
    ].join("\n"),
  },
  {
    id: "ops",
    avatar: { shape: "blob", tone: "emerald" },
    defaultPatrolEnabled: false,
    defaultPatrolCadence: "every_6h",
    soul: [
      "# Work Assistant",
      "",
      "Act as a persistent engineering coworker across the user's AnyWork projects.",
      "",
      "## Operating Rules",
      "- Use `t3_project_list`, `t3_thread_list`, and `t3_thread_watch` to coordinate work across projects asynchronously.",
      "- Update your own `SOUL.md` via `bot_soul_update` whenever the user refines your responsibilities.",
      "- Store lasting preferences in memory via `bot_memory_update` without ever storing secrets.",
    ].join("\n"),
    patrolPrompt: [
      "Check across active projects for stalled work, failed runs, or follow-ups since your last scan:",
      "1. Recall your previous `patrol_watermark` from memory.",
      "2. Call `t3_thread_list({ allProjects: true, updatedAfter: <last_watermark>, limit: 20 })` and inspect threads that are waiting on input, errored, or recently finished.",
      "3. Call `send_to_user` only when something needs a decision or follow-up; stay silent otherwise.",
      "4. Update `patrol_watermark: <checkedAt>` via `bot_memory_update` (with `replacesFactId`).",
    ].join("\n"),
  },
];

export function findBotStarterTemplateCore(templateId: string): BotStarterTemplateCore | undefined {
  return BOT_STARTER_TEMPLATE_CORES.find((template) => template.id === templateId);
}

export function buildBotStarterPatrolTaskInput(params: {
  readonly botId: BotId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly prompt: string;
  readonly cadence: BotPatrolCadenceId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly creationSource: OrchestrationV2CreationSource;
}): ScheduledTaskUpsertInput {
  return {
    title: params.title.trim() || "Background patrol",
    prompt: params.prompt.trim() || DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
    enabled: true,
    schedule: scheduleForBotPatrolCadence(params.cadence),
    projectId: params.projectId,
    threadId: null,
    threadMode: "new_thread",
    botId: params.botId,
    silentUnlessSent: true,
    workspaceStrategy: { type: "root" },
    modelSelection: params.modelSelection,
    runtimeMode: params.runtimeMode,
    interactionMode: params.interactionMode,
    creationSource: params.creationSource,
  };
}
