import {
  BotAvatarShape,
  DEFAULT_BOT_AVATAR,
  type BotAvatar as BotAvatarModel,
  type BotAvatarTone,
} from "@t3tools/contracts";
import {
  BOT_STARTER_TEMPLATE_CORES,
  DEFAULT_CUSTOM_BOT_PATROL_PROMPT,
  type BotPatrolCadenceId,
  type BotStarterTemplateId,
} from "@t3tools/shared/botStarterPatrol";
import { msg } from "gt-react";

const AUTO_TONES: ReadonlyArray<BotAvatarTone> = [
  "blue",
  "emerald",
  "amber",
  "violet",
  "rose",
  "cyan",
  "orange",
];

export function previewAvatarForName(name: string): BotAvatarModel {
  const trimmed = name.trim().toLowerCase();
  if (trimmed.length === 0) return DEFAULT_BOT_AVATAR;
  let hash = 2166136261;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  const shapes = BotAvatarShape.literals;
  return {
    shape: shapes[unsigned % shapes.length] ?? "squircle",
    tone: AUTO_TONES[(unsigned >>> 4) % AUTO_TONES.length] ?? "blue",
  };
}

export interface BotStarterTemplate {
  readonly id: BotStarterTemplateId;
  readonly label: string;
  readonly defaultName: string;
  readonly description: string;
  readonly avatar: BotAvatarModel;
  readonly soul: string;
  readonly defaultPatrolEnabled: boolean;
  readonly defaultPatrolCadence: BotPatrolCadenceId;
  readonly patrolTitle: string;
  readonly patrolPrompt: string;
}

const TEMPLATE_COPY: Record<
  BotStarterTemplateId,
  {
    readonly label: string;
    readonly defaultName: string;
    readonly description: string;
    readonly patrolTitle: string;
  }
> = {
  partner: {
    label: msg("Proactive partner"),
    defaultName: msg("Proactive Partner"),
    description: msg(
      "Quietly follows your threads and read-only connectors, chiming in only with high-signal insights.",
    ),
    patrolTitle: msg("Proactive cross-project patrol"),
  },
  upstream: {
    label: msg("Upstream watcher"),
    defaultName: msg("Upstream Watcher"),
    description: msg("Tracks upstream repo changes and highlights what affects our fork."),
    patrolTitle: msg("Upstream changes patrol"),
  },
  briefing: {
    label: msg("Daily briefing"),
    defaultName: msg("Daily Briefing"),
    description: msg("Reviews active projects and threads each morning with a crisp digest."),
    patrolTitle: msg("Daily status briefing"),
  },
  ops: {
    label: msg("Work assistant"),
    defaultName: msg("Work Assistant"),
    description: msg("Remembers preferences, delegates work across projects, and tracks progress."),
    patrolTitle: msg("Workspace follow-up patrol"),
  },
};

export const BOT_STARTER_TEMPLATES: ReadonlyArray<BotStarterTemplate> =
  BOT_STARTER_TEMPLATE_CORES.map((core) => ({
    ...core,
    ...TEMPLATE_COPY[core.id],
  }));

export const BOT_PATROL_CADENCE_OPTIONS: ReadonlyArray<{
  readonly value: BotPatrolCadenceId;
  readonly label: string;
}> = [
  { value: "every_4h", label: msg("Every 4 hours") },
  { value: "every_6h", label: msg("Every 6 hours") },
  { value: "every_12h", label: msg("Every 12 hours") },
  { value: "daily_morning", label: msg("Daily at 09:00") },
  { value: "weekdays_morning", label: msg("Weekdays at 09:00") },
];

export { DEFAULT_CUSTOM_BOT_PATROL_PROMPT };
