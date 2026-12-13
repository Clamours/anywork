import type {
  ConnectionStatus,
  EditorContextSnapshot,
  SkillSummary,
  TurnActivityItem,
} from "../shared/protocol.ts";

export type ComposerTrigger =
  | {
      readonly kind: "mention";
      readonly query: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: "slash";
      readonly query: string;
      readonly start: number;
      readonly end: number;
    };

export interface SlashActionItem {
  readonly id: string;
  readonly command: string;
  readonly description: string;
  readonly kind: "builtin" | "skill";
  readonly badge?: string;
}

export const BUILTIN_SLASH_ACTIONS: ReadonlyArray<SlashActionItem> = [
  {
    id: "side",
    command: "/side",
    description: "Open a Side Question beside this thread",
    kind: "builtin",
  },
  { id: "new", command: "/new", description: "Start a new conversation thread", kind: "builtin" },
  {
    id: "plan",
    command: "/plan",
    description: "Toggle Plan mode for structured planning",
    kind: "builtin",
  },
  {
    id: "context",
    command: "/context",
    description: "Attach active editor file or selection",
    kind: "builtin",
  },
  {
    id: "editor",
    command: "/editor",
    description: "Open current thread in a VS Code Editor Tab",
    kind: "builtin",
  },
  {
    id: "clear",
    command: "/clear",
    description: "Clear composer input and mentions",
    kind: "builtin",
  },
];

export function detectComposerTrigger(text: string, cursorPos: number): ComposerTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);

  // Slash command only triggers at the start of input or start of line.
  const slashMatch = /(?:^|\n)(\/[^\s/]*)$/.exec(before);
  if (slashMatch?.[1]) {
    const token = slashMatch[1];
    return {
      kind: "slash",
      query: token.slice(1),
      start: safeCursor - token.length,
      end: safeCursor,
    };
  }

  // @ mention triggers at start or after whitespace / opening punctuation.
  const mentionMatch = /(?:^|[\s([{"'])(@[^\s@]*)$/.exec(before);
  if (mentionMatch?.[1]) {
    const token = mentionMatch[1];
    return {
      kind: "mention",
      query: token.slice(1),
      start: safeCursor - token.length,
      end: safeCursor,
    };
  }

  return null;
}

export function applyComposerTriggerReplacement(input: {
  readonly text: string;
  readonly trigger: ComposerTrigger;
  readonly replacement: string;
}): { readonly nextText: string; readonly nextCursor: number } {
  const prefix = input.text.slice(0, input.trigger.start);
  const suffix = input.text.slice(input.trigger.end);
  const needsSpace =
    input.replacement.length > 0 &&
    !input.replacement.endsWith(" ") &&
    (suffix.length === 0 || !/^\s/.test(suffix));
  const inserted = needsSpace ? `${input.replacement} ` : input.replacement;
  return {
    nextText: `${prefix}${inserted}${suffix}`,
    nextCursor: prefix.length + inserted.length,
  };
}

export interface SlashActionDescriptions {
  readonly slashSide: string;
  readonly slashNew: string;
  readonly slashPlan: string;
  readonly slashContext: string;
  readonly slashEditor: string;
  readonly slashClear: string;
  readonly runSkill: (name: string) => string;
}

export function filterSlashActions(
  query: string,
  skills: ReadonlyArray<SkillSummary>,
  descriptions?: SlashActionDescriptions,
): ReadonlyArray<SlashActionItem> {
  const q = query.trim().toLowerCase();
  const builtins: ReadonlyArray<SlashActionItem> = descriptions
    ? [
        { id: "side", command: "/side", description: descriptions.slashSide, kind: "builtin" },
        { id: "new", command: "/new", description: descriptions.slashNew, kind: "builtin" },
        { id: "plan", command: "/plan", description: descriptions.slashPlan, kind: "builtin" },
        {
          id: "context",
          command: "/context",
          description: descriptions.slashContext,
          kind: "builtin",
        },
        {
          id: "editor",
          command: "/editor",
          description: descriptions.slashEditor,
          kind: "builtin",
        },
        { id: "clear", command: "/clear", description: descriptions.slashClear, kind: "builtin" },
      ]
    : BUILTIN_SLASH_ACTIONS;
  const skillItems: ReadonlyArray<SlashActionItem> = skills.map((skill) => ({
    id: `skill:${skill.name}`,
    command: `/${skill.name}`,
    description:
      skill.description ||
      (descriptions ? descriptions.runSkill(skill.name) : `Run ${skill.name} skill`),
    kind: "skill",
    badge: skill.providerLabel,
  }));
  const combined = [...builtins, ...skillItems];
  if (!q) return combined;
  return combined.filter(
    (item) => item.command.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
  );
}

export interface ComposerPrefillResolution {
  readonly shouldAutoSend: boolean;
  readonly draftText?: string;
  readonly autoSendText?: string;
  readonly pinnedEditorContext?: EditorContextSnapshot;
}

/**
 * Decides how to handle a `composerPrefill` message from the extension host.
 * Never fires `sendMessage` while disconnected/connecting so the user's prompt is preserved
 * in the composer instead of being dropped by a rejected RPC.
 */
export function resolveComposerPrefillAction(input: {
  readonly connectionStatus: ConnectionStatus;
  readonly text?: string;
  readonly autoSend?: boolean;
  readonly editorContext?: EditorContextSnapshot;
}): ComposerPrefillResolution {
  if (input.text === undefined) {
    return {
      shouldAutoSend: false,
      ...(input.editorContext ? { pinnedEditorContext: input.editorContext } : {}),
    };
  }
  if (input.autoSend && input.connectionStatus === "connected" && input.text.trim().length > 0) {
    return {
      shouldAutoSend: true,
      autoSendText: input.text,
      ...(input.editorContext ? { pinnedEditorContext: input.editorContext } : {}),
    };
  }
  return {
    shouldAutoSend: false,
    draftText: input.text,
    ...(input.editorContext ? { pinnedEditorContext: input.editorContext } : {}),
  };
}

/**
 * Replaces occurrences of the active workspace root prefix with workspace-relative paths
 * so activity rows stay readable in narrow VS Code sidebars.
 */
export function formatWorkspaceDisplayText(text: string, workspaceRoot: string | null): string {
  if (!text || !workspaceRoot) return text;
  const trimmedRoot = workspaceRoot.trim().replace(/[\\/]+$/, "");
  if (!trimmedRoot) return text;
  const posixRoot = trimmedRoot.replace(/\\/g, "/");
  const candidates = posixRoot === trimmedRoot ? [trimmedRoot] : [trimmedRoot, posixRoot];
  let result = text;
  for (const root of candidates) {
    if (result === root) {
      return ".";
    }
    const slashPrefix = `${root}/`;
    if (result.includes(slashPrefix)) {
      result = result.split(slashPrefix).join("");
    }
    const backslashPrefix = `${root}\\`;
    if (result.includes(backslashPrefix)) {
      result = result.split(backslashPrefix).join("");
    }
  }
  return result;
}

export function hasValidQuestionAnswers(
  questions: ReadonlyArray<{ readonly id: string }>,
  answers: Readonly<Record<string, string | ReadonlyArray<string>>>,
): boolean {
  if (questions.length === 0) return true;
  return questions.every((question) => {
    const value = answers[question.id];
    if (typeof value === "string") {
      return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
      return value.some((item) => item.trim().length > 0);
    }
    return false;
  });
}

export interface ActivityGroupLabels {
  readonly workedSteps: (count: number) => string;
  readonly editedFiles: (count: number) => string;
  readonly ranCommands: (count: number) => string;
  readonly exploredItems: (count: number) => string;
}

export function summarizeActivityGroup(
  items: ReadonlyArray<Pick<TurnActivityItem, "type">>,
  labels: ActivityGroupLabels,
): string {
  const count = items.length;
  if (count === 0) return "";
  if (items.every((item) => item.type === "file_change")) {
    return labels.editedFiles(count);
  }
  if (items.every((item) => item.type === "command")) {
    return labels.ranCommands(count);
  }
  if (
    items.every(
      (item) =>
        item.type === "file_search" || item.type === "web_search" || item.type === "reasoning",
    )
  ) {
    return labels.exploredItems(count);
  }
  return labels.workedSteps(count);
}
