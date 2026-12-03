import {
  isListedThreadLineage,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { threadSearchSubject, type ThreadSearchShell } from "./state/threadSearch.ts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

const COMPOSER_THREAD_RESULT_LIMIT = 5;

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage">;

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
}

/**
 * Threads to reference from the composer, matched and ranked like the command
 * palette, without subagent threads or other threads' side chats. The agent reads threads
 * on its own server and on the machines it links to, so candidates stay within those, and a
 * linked machine's threads say which machine they are on.
 */
export function matchComposerThreadItems(
  input: {
    shells: ReadonlyArray<ComposerThreadCandidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeThreadId: ThreadId | null;
    query: string;
    /** Recency is measured against this time. */
    now: number;
  },
  resolve: MFunctionType = mFallback,
): ComposerThreadItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage.sideChat === true &&
    shell.environmentId === input.environmentId &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    shell.latestUserMessageAt !== null;
  const candidates = input.shells.filter(
    (shell) =>
      (shell.environmentId === input.environmentId ||
        input.linkedEnvironments.has(shell.environmentId)) &&
      shell.id !== input.excludeThreadId &&
      shell.archivedAt === null &&
      (isListedThreadLineage(shell.lineage) || isOwnSideChat(shell)),
  );
  return rankSearchItems(candidates, (shell, options) =>
    scoreThreadSearch(query, threadSearchSubject(shell, null), input.now, {
      ...options,
      picks: false,
    }),
  )
    .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
    .map(({ item: shell }) => {
      const machine =
        shell.environmentId === input.environmentId
          ? undefined
          : input.linkedEnvironments.get(shell.environmentId);
      return {
        id: `thread:${shell.environmentId}:${shell.id}`,
        type: "thread",
        thread: { environmentId: shell.environmentId, threadId: shell.id },
        label: shell.title,
        description: isOwnSideChat(shell)
          ? resolve(msg("Side chat"))
          : machine === undefined
            ? resolve(msg("Thread", { $context: "noun, search result type" }))
            : resolve(msg("Thread on {machine}", { machine })),
      };
    });
}

export interface ComposerProjectCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly isScratch?: true | undefined;
}

export interface ComposerProjectItem {
  readonly id: string;
  readonly type: "project";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly description: string;
}

const COMPOSER_PROJECT_RESULT_LIMIT = 5;

/**
 * Projects to reference from the composer `@` picker so agents and Bots can inspect
 * or coordinate work across projects without switching threads.
 */
export function matchComposerProjectItems(
  input: {
    projects: ReadonlyArray<ComposerProjectCandidate>;
    environmentId: EnvironmentId;
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeProjectId?: ProjectId | null;
    query: string;
  },
  resolve: MFunctionType = mFallback,
): ComposerProjectItem[] {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const matches: Array<{ readonly project: ComposerProjectCandidate; readonly rank: number }> = [];
  for (const project of input.projects) {
    if (project.archivedAt != null || project.isScratch === true) continue;
    if (
      project.environmentId !== input.environmentId &&
      !input.linkedEnvironments.has(project.environmentId)
    ) {
      continue;
    }
    if (
      input.excludeProjectId != null &&
      project.environmentId === input.environmentId &&
      project.id === input.excludeProjectId
    ) {
      continue;
    }
    const nameLower = foldSearchQuery(project.title);
    const cwdLower = foldSearchQuery(project.workspaceRoot);
    let rank = -1;
    if (nameLower === query) rank = 3;
    else if (nameLower.startsWith(query)) rank = 2;
    else if (nameLower.includes(query)) rank = 1;
    else if (cwdLower.includes(query)) rank = 0;
    if (rank >= 0) {
      matches.push({ project, rank });
    }
  }
  matches.sort(
    (left, right) =>
      right.rank - left.rank || left.project.title.localeCompare(right.project.title),
  );
  return matches.slice(0, COMPOSER_PROJECT_RESULT_LIMIT).map(({ project }) => {
    const machine =
      project.environmentId === input.environmentId
        ? undefined
        : input.linkedEnvironments.get(project.environmentId);
    return {
      id: `project:${project.environmentId}:${project.id}`,
      type: "project",
      environmentId: project.environmentId,
      projectId: project.id,
      workspaceRoot: project.workspaceRoot,
      label: project.title,
      description:
        machine === undefined
          ? resolve(msg("Project", { $context: "noun, search result type" }))
          : resolve(msg("Project on {machine}", { machine })),
    };
  });
}

export interface ComposerEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export interface ComposerEnvironmentItem {
  readonly id: string;
  readonly type: "environment";
  readonly environmentId: EnvironmentId;
  readonly machine: EnvironmentMachineKind;
  readonly label: string;
  readonly description: string;
}

/**
 * The user's machines the `@` picker offers, so the agent can link or work there. The
 * composer's own environment is left out. Like threads, they need a query: bare `@` stays a
 * file picker.
 */
export function matchComposerEnvironmentItems(
  input: {
    environments: ReadonlyArray<ComposerEnvironmentCandidate>;
    environmentId: EnvironmentId;
    query: string;
  },
  resolve: MFunctionType = mFallback,
): ComposerEnvironmentItem[] {
  const query = input.query.trim().toLowerCase();
  if (query.length === 0) return [];
  return input.environments
    .filter(
      (environment) =>
        environment.environmentId !== input.environmentId &&
        environment.label.toLowerCase().includes(query),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg("Machine", { $context: "noun, search result type" })),
    }));
}
