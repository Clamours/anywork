import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectTrashEntry } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { FileTextIcon, FolderIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { formatEntrySize } from "./projectHomeModel";

export function SpaceTrashDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly entries: ReadonlyArray<ProjectTrashEntry>;
  readonly isPending: boolean;
  readonly canWrite: boolean;
  readonly onMutated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const manageFile = useAtomCommand(projectEnvironment.manageFile, "manage workspace trash");
  const canManagePermission = useAtomValue(
    projectEnvironment.manageFile.permissionAtom(props.environmentId),
  );
  const canManageTrash = props.canWrite && canManagePermission;
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [confirmingEmpty, setConfirmingEmpty] = useState(false);

  const handleRestore = async (entry: ProjectTrashEntry) => {
    if (busyId !== null || !canManageTrash) return;
    setBusyId(entry.id);
    const result = await manageFile({
      environmentId: props.environmentId,
      input: {
        action: "restore-trash",
        cwd: props.cwd,
        trashId: entry.id,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setConfirmingDeleteId((current) => (current === entry.id ? null : current));
      props.onMutated();
      toastManager.add({
        type: "success",
        title: gt("Restored {name}", { name: result.value.relativePath ?? entry.name }),
      });
    }
  };

  const handleDeleteOne = async (entry: ProjectTrashEntry) => {
    if (busyId !== null || !canManageTrash) return;
    setBusyId(entry.id);
    const result = await manageFile({
      environmentId: props.environmentId,
      input: {
        action: "empty-trash",
        cwd: props.cwd,
        trashId: entry.id,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setConfirmingDeleteId(null);
      props.onMutated();
      toastManager.add({ type: "success", title: gt("Deleted permanently") });
    }
  };

  const handleEmptyAll = async () => {
    if (busyId !== null || !canManageTrash) return;
    setBusyId("__all__");
    const result = await manageFile({
      environmentId: props.environmentId,
      input: {
        action: "empty-trash",
        cwd: props.cwd,
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      setConfirmingEmpty(false);
      setConfirmingDeleteId(null);
      props.onMutated();
      toastManager.add({ type: "success", title: gt("Trash emptied") });
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setConfirmingEmpty(false);
          setConfirmingDeleteId(null);
        }
        props.onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Trash</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Removed files and folders stay here until you restore them or empty the trash
              permanently.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.isPending && props.entries.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              <T>Loading trash…</T>
            </p>
          ) : props.entries.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
              <Trash2Icon className="size-8 text-muted-foreground/40" aria-hidden />
              <p className="text-sm text-muted-foreground">
                <T>Trash is empty.</T>
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card/40">
              {props.entries.map((entry) => {
                const disabled = busyId !== null;
                const sizeLabel = formatEntrySize(entry.sizeBytes);
                return (
                  <li key={entry.id} className="flex items-center gap-3 px-3 py-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                      {entry.kind === "directory" ? (
                        <FolderIcon className="size-4 text-warning" aria-hidden />
                      ) : (
                        <FileTextIcon className="size-4 text-muted-foreground" aria-hidden />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">
                        {entry.name}
                      </div>
                      <div className="truncate text-2xs text-muted-foreground">
                        {[
                          entry.originalPath,
                          sizeLabel,
                          formatRelativeTimeLabel(entry.trashedAt, nowMs, messages),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {canManageTrash ? (
                      <div className="flex shrink-0 items-center gap-1">
                        {confirmingDeleteId === entry.id ? (
                          <>
                            <Button
                              size="xs"
                              variant="destructive"
                              disabled={disabled}
                              onClick={() => void handleDeleteOne(entry)}
                            >
                              <T>Delete</T>
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={disabled}
                              onClick={() => setConfirmingDeleteId(null)}
                            >
                              <T>Cancel</T>
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={disabled}
                              onClick={() => void handleRestore(entry)}
                            >
                              <RotateCcwIcon className="size-3" aria-hidden />
                              <T>Restore</T>
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={disabled}
                              aria-label={gt("Delete {name} permanently", { name: entry.name })}
                              onClick={() => setConfirmingDeleteId(entry.id)}
                            >
                              <Trash2Icon className="size-3.5 text-destructive" aria-hidden />
                            </Button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          {props.entries.length > 0 && canManageTrash ? (
            <div className="mr-auto flex items-center gap-1.5">
              {confirmingEmpty ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busyId !== null}
                    onClick={() => void handleEmptyAll()}
                  >
                    <T>Confirm empty</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busyId !== null}
                    onClick={() => setConfirmingEmpty(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={busyId !== null}
                  onClick={() => setConfirmingEmpty(true)}
                >
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Empty trash</T>
                </Button>
              )}
            </div>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => props.onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
