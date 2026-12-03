import {
  BotId,
  BotSlug,
  DEFAULT_BOT_AVATAR,
  DEFAULT_BOT_CONNECTOR_POLICY,
  DEFAULT_BOT_TOOLKIT_POLICY,
  IsoDateTime,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type BotRecord,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { classifyBotTriage, collectHiddenBotWorkspaceProjectIds } from "./botTriage.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

function makeBot(
  overrides: Omit<Partial<BotRecord>, "id" | "name"> & {
    readonly id: string;
    readonly name: string;
  },
): BotRecord {
  const { id, name, ...rest } = overrides;
  return {
    id: BotId.make(id),
    slug: BotSlug.make(id.replace(/_/g, "-")),
    name,
    description: "",
    avatar: DEFAULT_BOT_AVATAR,
    status: "active",
    homeProjectId: null,
    managedWorkspaceProjectId: null,
    primaryThreadId: null,
    lastReadAt: IsoDateTime.make("2026-11-30T08:00:00.000Z"),
    modelSelection: null,
    runtimeMode: "approval-required",
    interactionMode: "default",
    connectorPolicy: DEFAULT_BOT_CONNECTOR_POLICY,
    toolkitPolicy: DEFAULT_BOT_TOOLKIT_POLICY,
    isolateNativeMcp: true,
    autoMemory: true,
    browserProfileId: null,
    createdAt: IsoDateTime.make("2026-11-30T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-11-30T08:00:00.000Z"),
    ...rest,
  };
}

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell {
  return {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    updatedAt: DateTime.makeUnsafe("2026-11-30T08:00:00.000Z"),
    ...overrides,
  };
}

describe("botTriage", () => {
  it("classifies bots into needs_attention, in_progress, unread, read, paused, and archived buckets", () => {
    const tAttention = makeThread("thread_attn", {
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req_1"),
        kind: "command",
        createdAt: DateTime.makeUnsafe("2026-11-30T09:00:00.000Z"),
      },
      updatedAt: DateTime.makeUnsafe("2026-11-30T09:00:00.000Z"),
    });
    const tRunning = makeThread("thread_run", {
      status: "running",
      activeRunId: RunId.make("run_1"),
      updatedAt: DateTime.makeUnsafe("2026-11-30T09:05:00.000Z"),
    });
    const tUnread = makeThread("thread_unread", {
      status: "idle",
      updatedAt: DateTime.makeUnsafe("2026-11-30T09:10:00.000Z"),
      latestVisibleMessage: {
        id: MessageId.make("msg_1"),
        role: "assistant",
        text: "Found 2 upstream commits worth cherry-picking.",
        updatedAt: DateTime.makeUnsafe("2026-11-30T09:10:00.000Z"),
      },
    });
    const tRead = makeThread("thread_read", {
      status: "idle",
      updatedAt: DateTime.makeUnsafe("2026-11-30T07:30:00.000Z"),
      latestVisibleMessage: {
        id: MessageId.make("msg_2"),
        role: "assistant",
        text: "All clear.",
        updatedAt: DateTime.makeUnsafe("2026-11-30T07:30:00.000Z"),
      },
    });

    const bots: ReadonlyArray<BotRecord> = [
      makeBot({ id: "bot_read", name: "Calm Bot", primaryThreadId: tRead.id }),
      makeBot({ id: "bot_unread", name: "Upstream Bot", primaryThreadId: tUnread.id }),
      makeBot({ id: "bot_run", name: "Builder Bot", primaryThreadId: tRunning.id }),
      makeBot({ id: "bot_attn", name: "Release Bot", primaryThreadId: tAttention.id }),
      makeBot({ id: "bot_paused", name: "Paused Bot", status: "paused" }),
      makeBot({ id: "bot_arch", name: "Old Bot", status: "archived" }),
    ];

    const result = classifyBotTriage({
      bots,
      threadsById: new Map([
        [tAttention.id, tAttention],
        [tRunning.id, tRunning],
        [tUnread.id, tUnread],
        [tRead.id, tRead],
      ]),
    });

    expect(result.needsAttention.map((e) => e.bot.id)).toEqual(["bot_attn"]);
    expect(result.needsAttention[0]?.attentionReason).toBe("pending_request");
    expect(result.inProgress.map((e) => e.bot.id)).toEqual(["bot_run"]);
    expect(result.unread.map((e) => e.bot.id)).toEqual(["bot_unread"]);
    expect(result.unread[0]?.latestPreviewText).toBe(
      "Found 2 upstream commits worth cherry-picking.",
    );
    expect(result.read.map((e) => e.bot.id)).toEqual(["bot_read"]);
    expect(result.paused.map((e) => e.bot.id)).toEqual(["bot_paused"]);
    expect(result.archived.map((e) => e.bot.id)).toEqual(["bot_arch"]);
    expect(result.sidebarBadgeTone).toBe("attention");
    expect(result.unreadCount).toBe(1);
  });

  it("collects only managed private bot workspace project IDs for hiding from Projects", () => {
    const managedId = ProjectId.make("proj_bot_managed");
    const userProjectId = ProjectId.make("proj_real_repo");
    const hidden = collectHiddenBotWorkspaceProjectIds([
      makeBot({
        id: "bot_1",
        name: "Private Bot",
        homeProjectId: managedId,
        managedWorkspaceProjectId: managedId,
      }),
      makeBot({
        id: "bot_2",
        name: "Repo Bot",
        homeProjectId: userProjectId,
        managedWorkspaceProjectId: null,
      }),
    ]);

    expect(hidden.has(managedId)).toBe(true);
    expect(hidden.has(userProjectId)).toBe(false);
  });
});
