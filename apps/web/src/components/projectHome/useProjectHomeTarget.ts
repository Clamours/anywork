import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { useState } from "react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import {
  resolvePrimaryProjectGroupMember,
  resolveSidebarProjectScopeKey,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { useAllEnvironmentProjectSnapshotsReady } from "../../state/entities";

export interface ProjectHomeTarget {
  readonly group: SidebarProjectSnapshot;
  readonly projectRef: ScopedProjectRef;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly displayName: string;
}

export type ProjectHomeTargetState =
  | { readonly status: "loading" }
  | { readonly status: "missing" }
  | { readonly status: "redirect"; readonly projectKey: string }
  | { readonly status: "ready"; readonly target: ProjectHomeTarget };

interface LastResolvedProject {
  readonly routeKey: string;
  readonly memberKeys: ReadonlyArray<string>;
}

function sameResolvedProject(
  left: LastResolvedProject | null,
  right: LastResolvedProject,
): boolean {
  return (
    left !== null &&
    left.routeKey === right.routeKey &&
    left.memberKeys.length === right.memberKeys.length &&
    left.memberKeys.every((key, index) => key === right.memberKeys[index])
  );
}

/**
 * The route's `projectKey` is a logical sidebar group key. The representative member is the
 * physical project whose directory the home page browses and whose recent threads appear in the
 * overview.
 */
export function useProjectHomeTarget(projectKey: string): ProjectHomeTargetState {
  const groups = useSidebarProjectGroups();
  const snapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const [lastResolved, setLastResolved] = useState<LastResolvedProject | null>(null);
  // Scratch groups key off a resolved logical key, not the group's raw projectKey.
  const key = resolveSidebarProjectScopeKey({ groups, key: projectKey });
  const group = groups.find((candidate) => candidate.projectKey === key) ?? null;

  if (group !== null) {
    const member = resolvePrimaryProjectGroupMember(group);
    if (member !== null) {
      const current: LastResolvedProject = {
        routeKey: projectKey,
        memberKeys: group.memberProjects.map((candidate) => candidate.physicalProjectKey),
      };
      if (!sameResolvedProject(lastResolved, current)) {
        setLastResolved(current);
      }
      return {
        status: "ready",
        target: {
          group,
          projectRef: scopeProjectRef(member.environmentId, member.id),
          environmentId: member.environmentId,
          workspaceRoot: member.workspaceRoot,
          displayName: group.displayName,
        },
      };
    }
  }

  // Follow the project to its successor group when a checkout grouping rule changes its key.
  if (lastResolved !== null && lastResolved.routeKey === projectKey) {
    const successor = groups.find((candidate) =>
      candidate.memberProjects.some((member) =>
        lastResolved.memberKeys.includes(member.physicalProjectKey),
      ),
    );
    if (successor) {
      return { status: "redirect", projectKey: successor.projectKey };
    }
  }

  return snapshotsReady ? { status: "missing" } : { status: "loading" };
}
