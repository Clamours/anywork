import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ListChecksIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import {
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { OfficeStagedEditRequest } from "./officeEditRequest.logic";

export interface OfficeEditQueueDockProps {
  readonly items: ReadonlyArray<OfficeStagedEditRequest>;
  readonly activeItemId: string | null;
  readonly listOpen: boolean;
  readonly onListOpenChange: (open: boolean) => void;
  readonly onFocusItem: (item: OfficeStagedEditRequest) => void;
  readonly onUpdateInstruction: (id: string, instruction: string) => void;
  readonly onRemoveItem: (id: string) => void;
  readonly onCancelAll: () => void;
  readonly onSendAll: () => void;
}

function stopSurfaceEvent(
  event:
    | MouseEvent
    | PointerEvent
    | KeyboardEvent
    | ClipboardEvent
    | CompositionEvent
    | SyntheticEvent,
): void {
  event.stopPropagation();
}

/** Bottom floating batch-review dock & stacked annotation list shared across Word, PDF, PPT, and Excel. */
export function OfficeEditQueueDock(props: OfficeEditQueueDockProps) {
  const gt = useGT();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");

  if (props.items.length === 0) return null;

  const activeIndex = props.items.findIndex((item) => item.id === props.activeItemId);

  const stepActive = (delta: -1 | 1) => {
    if (props.items.length === 0) return;
    const baseIndex = activeIndex >= 0 ? activeIndex : delta > 0 ? -1 : 0;
    const nextIndex = (baseIndex + delta + props.items.length) % props.items.length;
    const target = props.items[nextIndex];
    if (target) {
      props.onFocusItem(target);
    }
  };

  const beginEdit = (item: OfficeStagedEditRequest) => {
    setEditingId(item.id);
    setDraftText(item.instruction);
  };

  const commitEdit = () => {
    if (!editingId) return;
    const trimmed = draftText.trim();
    if (trimmed) {
      props.onUpdateInstruction(editingId, trimmed);
    }
    setEditingId(null);
    setDraftText("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftText("");
  };

  const handleEditKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
    }
  };

  const countLabel = gt("{count, plural, one {1 change request} other {{count} change requests}}", {
    count: props.items.length,
  });

  return (
    <div
      data-testid="office-edit-queue-dock"
      className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex flex-col items-center gap-2 font-sans"
    >
      {props.listOpen ? (
        <div
          data-testid="office-edit-queue-popover"
          className="dropdown-glass pointer-events-auto w-full max-w-[380px] overflow-hidden rounded-xl text-popover-foreground"
          onPointerDown={stopSurfaceEvent}
          onPointerUp={stopSurfaceEvent}
          onMouseDown={stopSurfaceEvent}
          onClick={stopSurfaceEvent}
          onKeyDown={stopSurfaceEvent}
          onKeyUp={stopSurfaceEvent}
          onPaste={stopSurfaceEvent}
          onBeforeInput={stopSurfaceEvent}
          onCompositionStart={stopSurfaceEvent}
        >
          <div className="max-h-64 divide-y divide-border/60 overflow-y-auto">
            {props.items.map((item, index) => {
              const isActive = item.id === props.activeItemId;
              const isEditing = editingId === item.id;
              return (
                <div
                  key={item.id}
                  data-testid="office-edit-queue-item"
                  data-active={isActive ? "true" : "false"}
                  className={cn(
                    "group flex flex-col gap-1.5 px-3 py-2.5 transition-colors",
                    isActive ? "bg-accent/55" : "hover:bg-accent/35",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => props.onFocusItem(item)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      <span
                        className={cn(
                          "inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs font-semibold tabular-nums",
                          isActive
                            ? "bg-primary text-primary-foreground"
                            : "bg-foreground/10 text-foreground",
                        )}
                      >
                        {index + 1}
                      </span>
                      <span className="truncate text-2xs font-medium text-muted-foreground">
                        {item.locationBadge}
                      </span>
                    </button>
                    {!isEditing ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-muted"
                          aria-label={gt("Edit change request")}
                          data-testid="office-edit-queue-item-edit"
                          onClick={() => beginEdit(item)}
                        >
                          <PencilIcon />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost-destructive"
                          aria-label={gt("Remove change request")}
                          data-testid="office-edit-queue-item-remove"
                          onClick={() => props.onRemoveItem(item.id)}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={() => props.onFocusItem(item)}
                    className="flex min-w-0 cursor-pointer items-start gap-2 text-left"
                  >
                    {item.imagePreviewUrl ? (
                      <img
                        src={item.imagePreviewUrl}
                        alt={item.locationBadge}
                        className="h-9 w-14 shrink-0 rounded border border-border/60 bg-muted object-contain"
                      />
                    ) : null}
                    <p className="line-clamp-2 min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
                      {item.excerptPreview}
                    </p>
                  </button>

                  {isEditing ? (
                    <div className="flex items-center gap-1 pt-0.5">
                      <input
                        type="text"
                        autoFocus
                        value={draftText}
                        onChange={(event) => setDraftText(event.currentTarget.value)}
                        onKeyDown={handleEditKeyDown}
                        aria-label={gt("Edit change request")}
                        data-testid="office-edit-queue-item-input"
                        className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground caret-foreground focus:ring-1 focus:ring-inset focus:ring-ring focus:outline-none"
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="default"
                        disabled={!draftText.trim()}
                        aria-label={gt("Save")}
                        data-testid="office-edit-queue-item-save"
                        onClick={commitEdit}
                      >
                        <CheckIcon />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Cancel")}
                        onClick={cancelEdit}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  ) : (
                    <p className="break-words text-xs font-medium text-foreground">
                      {item.instruction}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div
        className="dropdown-glass pointer-events-auto inline-flex max-w-full items-center gap-1 rounded-full py-1 pr-1.5 pl-2.5 text-xs text-popover-foreground"
        onPointerDown={stopSurfaceEvent}
        onPointerUp={stopSurfaceEvent}
        onMouseDown={stopSurfaceEvent}
        onClick={stopSurfaceEvent}
        onKeyDown={stopSurfaceEvent}
        onKeyUp={stopSurfaceEvent}
      >
        <button
          type="button"
          data-testid="office-edit-queue-toggle"
          aria-expanded={props.listOpen}
          onClick={() => props.onListOpenChange(!props.listOpen)}
          className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full px-1.5 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-accent"
        >
          <ListChecksIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="tabular-nums">{countLabel}</span>
        </button>

        {props.items.length > 1 ? (
          <div className="flex items-center">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Previous change request")}
              data-testid="office-edit-queue-prev"
              onClick={() => stepActive(-1)}
            >
              <ChevronUpIcon />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Next change request")}
              data-testid="office-edit-queue-next"
              onClick={() => stepActive(1)}
            >
              <ChevronDownIcon />
            </Button>
          </div>
        ) : null}

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />

        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-testid="office-edit-queue-cancel"
          onClick={props.onCancelAll}
        >
          {gt("Cancel")}
        </Button>

        <Button
          type="button"
          size="xs"
          variant="default"
          data-testid="office-edit-queue-send"
          onClick={props.onSendAll}
        >
          {gt("Send")}
        </Button>
      </div>
    </div>
  );
}
