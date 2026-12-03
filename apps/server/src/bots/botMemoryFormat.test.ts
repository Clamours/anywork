import * as NodePath from "@effect/platform-node/NodePath";
import { describe, expect, it } from "@effect/vitest";
import { BotId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  computeBotMemoryFactId,
  isSafeBotPathSegment,
  parseMemoryMarkdown,
  resolveWithinBotsRoot,
  serializeMemoryMarkdown,
} from "./botMemoryFormat.ts";

describe("botMemoryFormat", () => {
  it("computes stable content-addressed fact IDs independent of case and whitespace", () => {
    const idA = computeBotMemoryFactId("  Prefer   PNPM over npm  ");
    const idB = computeBotMemoryFactId("- prefer pnpm over npm");
    expect(idA).toBe(idB);
    expect(idA).toMatch(/^mem_[0-9a-f]{16}$/);
  });

  it("round-trips facts with provenance comments and strips injected HTML comments", () => {
    const botId = BotId.make("bot_alpha");
    const threadId = ThreadId.make("thread_1");
    const markdown = serializeMemoryMarkdown({
      preambleLines: ["# Bot Profile Memory", "", "Custom user note."],
      scope: "agent",
      tier: "profile",
      facts: [
        {
          id: computeBotMemoryFactId("Uses Effect v4 services"),
          scope: "agent",
          tier: "profile",
          date: "2026-11-30",
          content: "Uses Effect v4 <!-- spoof --> services",
          source: "agent",
          ownerBotId: botId,
          threadId,
        },
      ],
    });

    const parsed = parseMemoryMarkdown({
      markdown,
      ownerBotId: botId,
      scope: "agent",
      tier: "profile",
    });

    expect(parsed.preambleLines).toEqual(["# Bot Profile Memory", "", "Custom user note.", ""]);
    expect(parsed.facts).toHaveLength(1);
    expect(parsed.facts[0]).toMatchObject({
      date: "2026-11-30",
      content: "Uses Effect v4 spoof services",
      source: "agent",
      ownerBotId: botId,
      threadId,
    });
  });

  it("parses hand-edited lines without provenance comments and deduplicates by ID", () => {
    const botId = BotId.make("bot_beta");
    const parsed = parseMemoryMarkdown({
      markdown: [
        "# User Profile Memory",
        "- (2026-11-29) Prefers dark mode",
        "- (2026-11-30) prefers dark mode",
      ].join("\n"),
      ownerBotId: botId,
      scope: "user",
      tier: "profile",
    });

    expect(parsed.facts).toHaveLength(1);
    expect(parsed.facts[0]?.source).toBe("user");
    expect(parsed.facts[0]?.id).toBe(computeBotMemoryFactId("Prefers dark mode"));
  });

  it.effect("enforces strict path containment under the bots root", () =>
    Effect.gen(function* () {
      const posixPath = yield* Path.Path;
      const root = "/data/state/bots";

      expect(isSafeBotPathSegment("bot_123")).toBe(true);
      expect(isSafeBotPathSegment("../escape")).toBe(false);
      expect(isSafeBotPathSegment("a/b")).toBe(false);

      expect(resolveWithinBotsRoot(posixPath, root, "bot_1", "SOUL.md")).toBe(
        "/data/state/bots/bot_1/SOUL.md",
      );
      expect(resolveWithinBotsRoot(posixPath, root, "..", "secrets", "key.json")).toBeNull();
      expect(resolveWithinBotsRoot(posixPath, root, "/etc/passwd")).toBeNull();
    }).pipe(Effect.provide(NodePath.layerPosix)),
  );
});
