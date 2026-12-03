import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  botExposesReadOnlyConnectorToolsDirectly,
  BotError,
  type BotAvatar as BotAvatarModel,
  type BotConnectorPolicy,
  type BotToolkitPolicy,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, type useMessages } from "gt-react";

export type BotsDetailTab = "activity" | "memory" | "profile" | "capabilities";

export const isBotError = Schema.is(BotError);
export const MANAGED_WORKSPACE_SENTINEL = "__managed_workspace__";

export const RUNTIME_MODE_OPTIONS: ReadonlyArray<{
  readonly value: RuntimeMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "approval-required",
    label: msg("Approval required"),
    description: msg("Ask before editing files or running shell commands."),
  },
  {
    value: "auto-accept-edits",
    label: msg("Auto-accept edits"),
    description: msg("Edit files automatically; ask before running commands."),
  },
  {
    value: "auto",
    label: msg("Auto"),
    description: msg("Run workspace actions automatically within sandbox guardrails."),
  },
  {
    value: "full-access",
    label: msg("Full access"),
    description: msg("Execute tools and commands autonomously without approval prompts."),
  },
];

export const INTERACTION_MODE_OPTIONS: ReadonlyArray<{
  readonly value: ProviderInteractionMode;
  readonly label: string;
}> = [
  { value: "default", label: msg("Default (execute)") },
  { value: "plan", label: msg("Plan first") },
];

export const TOOLKIT_ITEMS: ReadonlyArray<{
  readonly key: keyof BotToolkitPolicy;
  readonly label: string;
  readonly description: string;
}> = [
  {
    key: "orchestration",
    label: msg("Cross-project & thread tools"),
    description: msg(
      "List/read projects and threads, send follow-ups, and watch thread milestones.",
    ),
  },
  {
    key: "browser",
    label: msg("Browser automation"),
    description: msg("Navigate web pages, inspect UI state, and interact with sites."),
  },
  {
    key: "office",
    label: msg("Office documents"),
    description: msg("Read and edit spreadsheets, slides, and Word documents."),
  },
  {
    key: "worktree",
    label: msg("Git worktrees"),
    description: msg("Inspect and manage isolated git worktrees inside workspaces."),
  },
  {
    key: "pullRequests",
    label: msg("Pull requests"),
    description: msg("Read and interact with GitHub pull requests and review threads."),
  },
  {
    key: "issues",
    label: msg("Issues"),
    description: msg("Query and update project issue trackers."),
  },
];

export function formatBotFailure(
  error: unknown,
  fallback: string,
  resolve: ReturnType<typeof useMessages>,
): string {
  if (isBotError(error)) return error.message;
  return thrownErrorMessage(error, resolve) ?? fallback;
}

export function sameAvatar(a: BotAvatarModel, b: BotAvatarModel): boolean {
  return a.shape === b.shape && a.tone === b.tone;
}

export function sameConnectorPolicy(a: BotConnectorPolicy, b: BotConnectorPolicy): boolean {
  if (a.mode !== b.mode) return false;
  if (botExposesReadOnlyConnectorToolsDirectly(a) !== botExposesReadOnlyConnectorToolsDirectly(b)) {
    return false;
  }
  if (a.mode === "all" || b.mode === "all") return true;
  if (a.connectorIds.length !== b.connectorIds.length) return false;
  const setB = new Set(b.connectorIds);
  return a.connectorIds.every((id) => setB.has(id));
}

export function sameToolkitPolicy(a: BotToolkitPolicy, b: BotToolkitPolicy): boolean {
  return (
    a.browser === b.browser &&
    a.office === b.office &&
    a.orchestration === b.orchestration &&
    a.worktree === b.worktree &&
    a.pullRequests === b.pullRequests &&
    a.issues === b.issues
  );
}

export function sameModelSelection(a: ModelSelection | null, b: ModelSelection | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.instanceId === b.instanceId && a.model === b.model;
}
