// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Digest is effectful; memory fact IDs and formatting stay synchronous plain functions.
import * as NodeCrypto from "node:crypto";
import {
  BOT_MEMORY_FACT_MAX_CHARS,
  type BotId,
  type BotMemoryFact,
  type BotMemoryScope,
  type BotMemorySource,
  type BotMemoryTier,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as Path from "effect/Path";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

const SAFE_BOT_ID_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_MONTH_SEGMENT = /^\d{4}-\d{2}$/;
const FACT_LINE_PATTERN = /^-\s+\((\d{4}-\d{2}-\d{2})\)\s+(.*)$/;
const PROVENANCE_COMMENT_PATTERN = /\s*<!--\s*([^>]*?)\s*-->\s*$/;

/** Synchronous UTF-8 SHA-256 hex digest for pure memory formatting helpers. */
export function sha256Hex(input: string): string {
  return NodeCrypto.createHash("sha256").update(input).digest("hex");
}

export function isSafeBotPathSegment(value: string): boolean {
  return SAFE_BOT_ID_SEGMENT.test(value) && value !== "." && value !== "..";
}

export function isSafeMonthKey(value: string): boolean {
  return SAFE_MONTH_SEGMENT.test(value);
}

/**
 * Resolves a path strictly within `botsRoot`, blocking traversal segments and out-of-root targets.
 */
export function resolveWithinBotsRoot(
  path: Path.Path,
  botsRoot: string,
  ...segments: ReadonlyArray<string>
): string | null {
  const resolvedRoot = path.resolve(botsRoot);
  const candidate = path.resolve(resolvedRoot, ...segments);
  return isWithinRoot(path, candidate, resolvedRoot) ? candidate : null;
}

export function normalizeMemoryFactContent(raw: string): string {
  const collapsed = raw
    .replaceAll("<!--", "")
    .replaceAll("-->", "")
    .replace(/\s+/g, " ")
    .replace(/^[-*]\s+/, "")
    .trim();
  return collapsed.slice(0, BOT_MEMORY_FACT_MAX_CHARS);
}

/**
 * Content-addressed deterministic fact ID used to deduplicate identical facts within a shard.
 */
export function computeBotMemoryFactId(content: string): string {
  const normalized = normalizeMemoryFactContent(content).toLowerCase();
  return `mem_${sha256Hex(normalized).slice(0, 16)}`;
}

export function formatUtcDate(now: DateTime.DateTime): string {
  return DateTime.formatIso(DateTime.toUtc(now)).slice(0, 10);
}

export function formatMonthKey(dateStr: string, fallbackNow: DateTime.DateTime): string {
  const month = dateStr.slice(0, 7);
  return isSafeMonthKey(month) ? month : formatUtcDate(fallbackNow).slice(0, 7);
}

function formatMemoryFactLine(fact: BotMemoryFact): string {
  const sanitized = normalizeMemoryFactContent(fact.content);
  const metaParts = [`id:${fact.id}`, `source:${fact.source}`];
  if (fact.threadId !== undefined) {
    metaParts.push(`thread:${fact.threadId}`);
  }
  return `- (${fact.date}) ${sanitized} <!-- ${metaParts.join(" ")} -->`;
}

export interface ParsedMemoryFile {
  readonly preambleLines: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<BotMemoryFact>;
}

export function parseMemoryMarkdown(input: {
  readonly markdown: string;
  readonly ownerBotId: BotId;
  readonly scope: BotMemoryScope;
  readonly tier: BotMemoryTier;
}): ParsedMemoryFile {
  const lines = input.markdown.split(/\r?\n/);
  const preambleLines: string[] = [];
  const facts: BotMemoryFact[] = [];
  const seenIds = new Set<string>();
  let sawFirstFact = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const match = FACT_LINE_PATTERN.exec(trimmed);
    if (!match) {
      if (!sawFirstFact) {
        preambleLines.push(rawLine);
      }
      continue;
    }

    sawFirstFact = true;
    const date = match[1]!;
    let body = match[2]!.trim();

    let id: string | undefined;
    let source: BotMemorySource = "user";
    let threadId: ThreadId | undefined;

    const commentMatch = PROVENANCE_COMMENT_PATTERN.exec(body);
    if (commentMatch) {
      body = body.slice(0, commentMatch.index).trim();
      const tokens = commentMatch[1]!.split(/\s+/).filter(Boolean);
      for (const token of tokens) {
        const sepIdx = token.indexOf(":");
        if (sepIdx <= 0) continue;
        const key = token.slice(0, sepIdx);
        const value = token.slice(sepIdx + 1);
        if (key === "id" && value.length > 0) {
          id = value;
        } else if (key === "source" && (value === "user" || value === "agent")) {
          source = value;
        } else if (key === "thread" && value.length > 0) {
          threadId = ThreadId.make(value);
        }
      }
    }

    const content = normalizeMemoryFactContent(body);
    if (content.length === 0) continue;
    const factId = id ?? computeBotMemoryFactId(content);
    if (seenIds.has(factId)) continue;
    seenIds.add(factId);

    facts.push({
      id: factId,
      scope: input.scope,
      tier: input.tier,
      date,
      content,
      source,
      ownerBotId: input.ownerBotId,
      ...(threadId !== undefined ? { threadId } : {}),
    });
  }

  return { preambleLines, facts };
}

function defaultMemoryFileHeader(
  scope: BotMemoryScope,
  tier: BotMemoryTier,
  monthKey?: string,
): string {
  if (scope === "agent" && tier === "profile") {
    return "# Bot Profile Memory";
  }
  if (scope === "agent" && tier === "log") {
    return `# Bot Memory Log${monthKey ? ` (${monthKey})` : ""}`;
  }
  if (scope === "user" && tier === "profile") {
    return "# User Profile Memory";
  }
  return `# User Memory Log${monthKey ? ` (${monthKey})` : ""}`;
}

export function serializeMemoryMarkdown(input: {
  readonly preambleLines: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<BotMemoryFact>;
  readonly scope: BotMemoryScope;
  readonly tier: BotMemoryTier;
  readonly monthKey?: string;
}): string {
  const trimmedPreamble = [...input.preambleLines];
  while (trimmedPreamble.length > 0 && trimmedPreamble[trimmedPreamble.length - 1]?.trim() === "") {
    trimmedPreamble.pop();
  }
  const headerLines =
    trimmedPreamble.length > 0
      ? trimmedPreamble
      : [defaultMemoryFileHeader(input.scope, input.tier, input.monthKey)];

  const factLines = input.facts.map(formatMemoryFactLine);
  if (factLines.length === 0) {
    return `${headerLines.join("\n")}\n`;
  }
  return `${headerLines.join("\n")}\n\n${factLines.join("\n")}\n`;
}

export function defaultBotSoulTemplate(name: string, description: string): string {
  const lines = [
    `# ${name}`,
    "",
    description.trim().length > 0
      ? description.trim()
      : "You are a persistent assistant working inside AnyWork.",
    "",
    "## Working Principles",
    "- Reply like a sharp teammate in direct messages: lead with the takeaway, stay concise, and skip giant formal reports unless asked.",
    "- Treat recalled memory as advisory; verify against live files or threads before acting on stale details.",
    "- Save durable preferences, tracking state, and decisions via memory tools rather than creating scratch files unless asked; never store secrets or credentials.",
    "",
  ];
  return lines.join("\n");
}
