import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationV2ThreadContentChangeEntry, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { createContext, useEffect, useRef, type ReactNode } from "react";

import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";

export const FileMetadataThreadContext = createContext<ScopedThreadRef | null>(null);
const EMPTY_RETENTION = Atom.make(undefined);

/** Keeps fetched metadata across virtualized message-row unmounts. */
export function FileMetadataThreadProvider(props: {
  threadRef: ScopedThreadRef | null;
  cwd: string | undefined;
  contentChanges: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry> | undefined;
  children?: ReactNode;
}) {
  const { threadRef, cwd, contentChanges, children } = props;
  useAtomValue(threadRef ? projectEnvironment.fileMetadataThread(threadRef) : EMPTY_RETENTION);
  const invalidate = useAtomCommand(projectEnvironment.invalidateFileMetadata, {
    reportFailure: false,
  });
  const previous = useRef<{
    environmentId: ScopedThreadRef["environmentId"];
    threadId: ScopedThreadRef["threadId"];
    cwd: string;
    contentChanges: ReadonlyArray<OrchestrationV2ThreadContentChangeEntry>;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidates the server file metadata cache when thread content changes update
  useEffect(() => {
    if (!threadRef || !cwd || !contentChanges) {
      previous.current = null;
      return;
    }
    const before = previous.current;
    previous.current = { ...threadRef, cwd, contentChanges };
    if (
      !before ||
      before.environmentId !== threadRef.environmentId ||
      before.threadId !== threadRef.threadId ||
      before.cwd !== cwd
    )
      return;
    const oldById = new Map(before.contentChanges.map((entry) => [entry.id, entry]));
    const paths = new Set<string>();
    for (const entry of contentChanges) {
      const old = oldById.get(entry.id);
      oldById.delete(entry.id);
      if (old?.updatedAt === entry.updatedAt && old?.sizeBytes === entry.sizeBytes) continue;
      if (entry.localPath) paths.add(entry.localPath);
      if (old?.localPath) paths.add(old.localPath);
    }
    for (const entry of oldById.values()) {
      if (entry.localPath) paths.add(entry.localPath);
    }
    if (paths.size > 0)
      void invalidate({ environmentId: threadRef.environmentId, input: { paths: [...paths] } });
  }, [threadRef, cwd, contentChanges, invalidate]);

  return <FileMetadataThreadContext value={threadRef}>{children}</FileMetadataThreadContext>;
}
