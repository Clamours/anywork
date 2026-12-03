import type { ProjectContextRecord } from "@t3tools/contracts";
import { FolderIcon } from "lucide-react";
import { useGT } from "gt-react";

import { ContextChip, ContextChipLabel } from "./ContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/**
 * Inline chip for a referenced project, in the composer and in sent messages.
 */
export function ProjectContextChip(props: {
  record: Pick<ProjectContextRecord, "environmentId" | "projectId" | "title" | "workspaceRoot">;
  copyMarkdown?: string;
}) {
  const gt = useGT();
  const label = props.record.title.trim() || props.record.workspaceRoot;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="project"
            tabIndex={0}
            aria-label={gt("Project, {label}", { label })}
            data-markdown-copy={props.copyMarkdown}
          >
            <FolderIcon />
            <ContextChipLabel>{label}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">{props.record.workspaceRoot}</TooltipPopup>
    </Tooltip>
  );
}
