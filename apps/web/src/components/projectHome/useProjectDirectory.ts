import type { EnvironmentId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { type ProjectHomeEntry, toProjectHomeEntries } from "./projectHomeModel";

export interface ProjectDirectory {
  readonly entries: ReadonlyArray<ProjectHomeEntry>;
  readonly canReadFiles: boolean;
  readonly refresh: () => void;
}

export function useProjectDirectory(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
}): ProjectDirectory {
  const messages = useMessages();
  const access = useFilesystemReadAccess(input.environmentId, messages);
  const ready = input.environmentId !== null && input.cwd !== null && access.canReadFiles;

  const listing = useEnvironmentQuery(
    ready
      ? projectEnvironment.listEntries({
          environmentId: input.environmentId,
          input: { cwd: input.cwd, directoryPath: "" },
        })
      : null,
    messages,
  );

  return {
    entries: toProjectHomeEntries(listing.data?.entries ?? [], ""),
    canReadFiles: access.canReadFiles,
    refresh: listing.refresh,
  };
}
