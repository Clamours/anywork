import type { OrchestrationV2TurnItem, RunId } from "@t3tools/contracts";

const RICH_STRUCTURE_RE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s+\S/gm;

const INTERIM_NARRATION_START_RE =
  /^(?:now )?(?:let me|i(?:['’]ll| will| am|['’]m) (?:now |going to )?(?:check|read|look|inspect|run|search|edit|update|fix|test|verify|start|open|create|write|build|investigate|fetch|pull|push|commit|wait|watch|review|compare|trace|find|grep|scan|query|continue|proceed|try|clean|kill|stop)|i(?:['’]m| am) (?:now |still |currently )?(?:checking|reading|looking|inspecting|running|searching|editing|updating|fixing|testing|verifying|starting|opening|creating|writing|building|investigating|fetching|pulling|pushing|committing|waiting|watching|reviewing|comparing|tracing|finding|grepping|scanning|querying|continuing|proceeding|trying|cleaning|killing|stopping))\b/i;
// "Let me" also opens answers and sign-offs, such as "Let me be clear: ..." or "Let me know ...".
const ANSWER_OPENER_RE =
  /^(?:now )?let me\s+(?:just |briefly )?(?:take a (?:moment|second) to )?(?:know|be (?:clear|honest|direct|upfront|explicit)|summari[sz]e|explain|clarify|recap|answer|restate|reiterate)\b/i;

/** First-person progress notes such as "Let me check" or "I'm running". English only. */
function looksLikeInterimNarration(text: string): boolean {
  const trimmed = text.trim();
  return INTERIM_NARRATION_START_RE.test(trimmed) && !ANSWER_OPENER_RE.test(trimmed);
}

function isShortInterimNarration(text: string): boolean {
  return (
    text.length < 320 &&
    !text.includes("\n\n") &&
    !RICH_STRUCTURE_RE.test(text) &&
    !text.match(LIST_ITEM_RE) &&
    looksLikeInterimNarration(text)
  );
}

/** A short sign-off with no headings, code, tables, or real list. */
function isThinReply(text: string): boolean {
  return (
    text.length <= 260 &&
    !RICH_STRUCTURE_RE.test(text) &&
    (text.match(LIST_ITEM_RE)?.length ?? 0) < 2
  );
}

interface FoldReply {
  readonly id: string;
  readonly message: {
    readonly runId: RunId | null;
    readonly text: string;
    readonly streaming: boolean;
  };
  readonly item: OrchestrationV2TurnItem | undefined;
}

// Read the unfiltered timeline so a hidden tool still separates progress from the answer.
export function answersBeforeSignOffs<T>(
  entries: readonly T[],
  classify: (entry: T) => FoldReply | "reasoning" | null,
  start = 0,
): ReadonlySet<string> {
  const retained = new Set<string>();
  const seen = new Set<RunId>();
  let signOff: FoldReply | null = null;
  for (let index = entries.length - 1; index >= start; index--) {
    const reply = classify(entries[index]!);
    if (reply === "reasoning") continue;
    if (reply === null || reply.message.runId === null) {
      signOff = null;
      continue;
    }
    const { runId, text, streaming } = reply.message;
    if (!seen.has(runId)) {
      seen.add(runId);
      signOff = streaming ? null : reply;
      continue;
    }
    if (signOff?.message.runId !== runId || streaming) {
      signOff = null;
      continue;
    }
    const answer = text.trim();
    if (answer.length < 180) continue;
    const closing = signOff.message.text.trim();
    signOff = null;
    if (
      (reply.item?.type !== "assistant_message" || reply.item.phase === undefined) &&
      answer.length >= closing.length * 1.5 &&
      isThinReply(closing) &&
      !isShortInterimNarration(answer)
    ) {
      retained.add(reply.id);
    }
  }
  return retained;
}
