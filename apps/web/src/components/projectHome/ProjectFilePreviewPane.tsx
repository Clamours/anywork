import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { lazy, Suspense, useState } from "react";

import { newDraftId } from "../../lib/utils";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import type { ProjectHomeEntry } from "./projectHomeModel";

const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));

/**
 * Space view's right-hand document studio. Reuses the full `FilePreviewPanel`
 * so users get identical rich Markdown/Office editing, external-edit hot reload,
 * and Open In app across both Space view and Chat threads.
 */
export function ProjectFilePreviewPane(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | undefined;
  readonly projectName: string;
  readonly cwd: string;
  readonly entry: ProjectHomeEntry;
  readonly workspaceMutationId: string | null;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const [fallbackDraftId] = useState(newDraftId);

  return (
    <Suspense fallback={null}>
      <FilePreviewPanel
        environmentId={props.environmentId}
        cwd={props.cwd}
        projectName={props.projectName}
        projectId={props.projectId}
        relativePath={props.entry.path}
        threadRef={null}
        composerDraftTarget={fallbackDraftId}
        keybindings={keybindings}
        availableEditors={serverConfig?.availableEditors ?? []}
        openInShortcutEnabled={false}
        revealLine={null}
        revealRequestId={0}
        onOpenFile={props.onOpenFile}
        folderTrail={undefined}
        onPendingChange={() => {}}
        selectedFilePending={false}
        workspaceMutationId={props.workspaceMutationId}
        hideExplorer
      />
    </Suspense>
  );
}
