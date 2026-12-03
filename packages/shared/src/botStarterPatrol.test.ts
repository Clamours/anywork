import { BotId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_PATROL_CADENCE_IDS,
  BOT_STARTER_TEMPLATE_CORES,
  buildBotStarterPatrolTaskInput,
  findBotStarterTemplateCore,
  scheduleForBotPatrolCadence,
} from "./botStarterPatrol.ts";

describe("botStarterPatrol", () => {
  it("provides the Proactive Partner (Dot mode) template with background patrol enabled by default", () => {
    const partner = findBotStarterTemplateCore("partner");
    expect(partner).toBeDefined();
    expect(partner?.defaultPatrolEnabled).toBe(true);
    expect(partner?.defaultPatrolCadence).toBe("every_6h");
    expect(partner?.patrolPrompt).toContain("t3_thread_list");
    expect(partner?.patrolPrompt).toContain("updatedAfter");
    expect(partner?.patrolPrompt).toContain("<available_connectors>");
    expect(partner?.patrolPrompt).toContain("propose_scheduled_task");

    const nonPartnerDefaults = BOT_STARTER_TEMPLATE_CORES.filter(
      (template) => template.id !== "partner",
    ).map((template) => template.defaultPatrolEnabled);
    expect(nonPartnerDefaults).toEqual([false, false, false]);
  });

  it("maps every patrol cadence preset to a valid scheduled task schedule", () => {
    expect(BOT_PATROL_CADENCE_IDS.map((cadence) => scheduleForBotPatrolCadence(cadence))).toEqual([
      { type: "interval", everyMs: 4 * 60 * 60_000 },
      { type: "interval", everyMs: 6 * 60 * 60_000 },
      { type: "interval", everyMs: 12 * 60 * 60_000 },
      { type: "fixed_time", timeOfDay: "09:00" },
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
    ]);
  });

  it("builds a quiet background routine input bound to the created bot", () => {
    const partner = findBotStarterTemplateCore("partner")!;
    const input = buildBotStarterPatrolTaskInput({
      botId: BotId.make("bot_partner"),
      projectId: ProjectId.make("proj_home"),
      title: "Proactive cross-project patrol",
      prompt: partner.patrolPrompt,
      cadence: "every_6h",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "auto",
      interactionMode: "default",
      creationSource: "web",
    });

    expect(input).toMatchObject({
      title: "Proactive cross-project patrol",
      enabled: true,
      schedule: { type: "interval", everyMs: 6 * 60 * 60_000 },
      projectId: "proj_home",
      threadId: null,
      threadMode: "new_thread",
      botId: "bot_partner",
      silentUnlessSent: true,
      workspaceStrategy: { type: "root" },
      runtimeMode: "auto",
      interactionMode: "default",
      creationSource: "web",
    });
  });
});
