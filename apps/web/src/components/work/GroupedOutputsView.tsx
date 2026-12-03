import type { OutputThreadGroup } from "@t3tools/client-runtime/outputs-grouping";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  Trash2Icon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { deliverableCategoryIcon, deliverableHostLabel } from "../chat/deliverablePresentation";
import { FileVisualThumbnail } from "../projectHome/FileVisualThumbnail";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import type { OutputFileItem } from "./workOutputModel";

function outputItemKey(item: OutputFileItem): string {
  return `${item.projectKey}:${item.isWorkspaceFile === false ? "ext" : "ws"}:${item.path}:${item.name}`;
}

function OutputItemActionsMenu(props: {
  readonly item: OutputFileItem;
  readonly threadId: string | null;
  readonly canTrash: boolean;
  readonly triggerVariant: "ghost-muted" | "secondary";
  readonly onOpen: () => void;
  readonly onOpenThread?: () => void;
  readonly onOpenProject?: () => void;
  readonly onTrash: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant={props.triggerVariant}
            aria-label={gt("Actions for {name}", { name: props.item.name })}
          >
            <MoreHorizontalIcon className="size-3.5" aria-hidden />
          </Button>
        }
      />
      <MenuPopup align="end">
        <MenuItem onClick={props.onOpen}>
          <FileTextIcon className="size-3.5" aria-hidden />
          <T>Open & edit</T>
        </MenuItem>
        {props.threadId !== null && props.onOpenThread ? (
          <MenuItem onClick={props.onOpenThread}>
            <MessageSquareIcon className="size-3.5" aria-hidden />
            <T>Open chat</T>
          </MenuItem>
        ) : null}
        {props.onOpenProject ? (
          <MenuItem onClick={props.onOpenProject}>
            <FolderOpenIcon className="size-3.5" aria-hidden />
            <T>Open project</T>
          </MenuItem>
        ) : null}
        {props.canTrash ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={props.onTrash}>
              <Trash2Icon className="size-3.5" aria-hidden />
              <T>Move to Trash</T>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function OutputsListColumnHeader() {
  return (
    <div className="flex items-center gap-2 border-b border-border/50 px-2 pb-2 text-xs text-muted-foreground/80">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="min-w-0 flex-1">
          <T>Name</T>
        </span>
        <span className="w-12 shrink-0 text-right">
          <T>Type</T>
        </span>
        <span className="hidden w-20 shrink-0 text-right @lg:block">
          <T>Updated</T>
        </span>
        <span className="hidden w-16 shrink-0 text-right @2xl:block">
          <T>Size</T>
        </span>
      </div>
      <span className="w-6 shrink-0" aria-hidden />
    </div>
  );
}

export function OutputSessionSectionHeader(props: {
  readonly section: OutputThreadGroup<OutputFileItem>;
  readonly expanded: boolean;
  readonly indent?: "root" | "nested";
  readonly onToggle: () => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: string) => void;
}) {
  const gt = useGT();
  const { section, expanded, indent = "nested" } = props;
  const isThread = section.threadId !== null;
  const title = isThread ? section.threadTitle || gt("Untitled chat") : gt("Project files");

  return (
    <div
      data-testid="outputs-session-group"
      className={cn(
        "group/session flex items-center justify-between gap-2 rounded-lg py-1.5 pr-2 transition-colors hover:bg-accent/35",
        indent === "nested" ? "pl-6" : "pl-2",
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={props.onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDownIcon
          className={cn(
            "size-3 shrink-0 text-muted-foreground/80 transition-transform",
            !expanded && "-rotate-90",
          )}
          aria-hidden
        />
        {isThread ? (
          <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden />
        )}
        <span className="truncate text-xs font-medium text-foreground/90">{title}</span>
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground/75">
          {section.items.length}
        </span>
      </button>
      {isThread ? (
        <div className="shrink-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/session:opacity-100 pointer-coarse:opacity-100">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => props.onOpenThread(section.environmentId, section.threadId!)}
          >
            <T>Open chat</T>
            <ArrowUpRightIcon className="size-3" aria-hidden />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

const ROW_INDENT_CLASS = {
  none: "",
  shallow: "pl-5",
  deep: "pl-10",
} as const;

export function OutputSectionItemsList(props: {
  readonly items: ReadonlyArray<OutputFileItem>;
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly indent: keyof typeof ROW_INDENT_CLASS;
  readonly nowMs: number;
  readonly canTrashItem: (item: OutputFileItem) => boolean;
  readonly onOpen: (item: OutputFileItem) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: string) => void;
  readonly onOpenProject?: (projectKey: string) => void;
  readonly onTrash: (item: OutputFileItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const indentClass = ROW_INDENT_CLASS[props.indent];

  return (
    <div className="flex flex-col gap-0.5">
      {props.items.map((item) => {
        const icon = deliverableCategoryIcon(item.category);
        const Icon = icon.Icon;
        const typeLabel =
          item.extension || (item.hostApp ? deliverableHostLabel(item.hostApp, gt) : "");
        const updatedLabel = item.updatedAt
          ? formatRelativeTimeLabel(item.updatedAt, props.nowMs, messages)
          : "";
        const sizeLabel =
          item.sizeBytes && item.sizeBytes > 0
            ? formatAttachmentSize(item.sizeBytes, messages)
            : "";

        return (
          <div
            key={outputItemKey(item)}
            className="group/file flex items-center gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-accent/45"
          >
            <button
              type="button"
              onClick={() => props.onOpen(item)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md py-0.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <div className={cn("flex min-w-0 flex-1 items-center gap-2.5", indentClass)}>
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/70">
                  <Icon
                    className={cn("size-3.5 shrink-0 opacity-90", icon.className)}
                    aria-hidden
                  />
                </span>
                <div className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                  {item.parentDir ? (
                    <span className="hidden truncate text-xs text-muted-foreground/65 @2xl:inline">
                      {item.parentDir}
                    </span>
                  ) : null}
                </div>
              </div>
              <span className="w-12 shrink-0 text-right text-xs text-muted-foreground/80">
                {typeLabel}
              </span>
              <span className="hidden w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground @lg:block">
                {updatedLabel}
              </span>
              <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground/80 @2xl:block">
                {sizeLabel}
              </span>
            </button>
            <OutputItemActionsMenu
              item={item}
              threadId={props.threadId}
              canTrash={props.canTrashItem(item)}
              triggerVariant="ghost-muted"
              onOpen={() => props.onOpen(item)}
              onOpenThread={() => {
                if (props.threadId) props.onOpenThread(props.environmentId, props.threadId);
              }}
              {...(props.onOpenProject
                ? { onOpenProject: () => props.onOpenProject!(item.projectKey) }
                : {})}
              onTrash={() => props.onTrash(item)}
            />
          </div>
        );
      })}
    </div>
  );
}

export function OutputSectionItemsGrid(props: {
  readonly items: ReadonlyArray<OutputFileItem>;
  readonly environmentId: EnvironmentId;
  readonly threadId: string | null;
  readonly gridClassName: string;
  readonly nowMs: number;
  readonly canTrashItem: (item: OutputFileItem) => boolean;
  readonly onOpen: (item: OutputFileItem) => void;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: string) => void;
  readonly onOpenProject?: (projectKey: string) => void;
  readonly onTrash: (item: OutputFileItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  return (
    <div className={props.gridClassName}>
      {props.items.map((item) => {
        const metaLine = [
          item.extension || (item.hostApp ? deliverableHostLabel(item.hostApp, gt) : null),
          item.updatedAt ? formatRelativeTimeLabel(item.updatedAt, props.nowMs, messages) : null,
          item.sizeBytes && item.sizeBytes > 0
            ? formatAttachmentSize(item.sizeBytes, messages)
            : null,
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <div key={outputItemKey(item)} className="group relative flex min-w-0 flex-col">
            <button
              type="button"
              onClick={() => props.onOpen(item)}
              className="flex min-w-0 flex-1 cursor-pointer flex-col gap-2 rounded-2xl text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <div className="relative flex aspect-16/10 w-full items-center justify-center overflow-hidden rounded-2xl border border-border/55 bg-muted/55 transition-colors group-hover:border-border group-hover:bg-muted/80 dark:bg-card/85 dark:group-hover:bg-card">
                <FileVisualThumbnail
                  environmentId={item.environmentId}
                  cwd={item.workspaceRoot}
                  path={item.path}
                  name={item.name}
                  extension={item.extension}
                  previewKind={item.previewKind}
                  isWorkspaceFile={item.isWorkspaceFile}
                />
              </div>
              <div className="min-w-0 px-0.5">
                <div className="truncate text-sm font-medium text-foreground">{item.name}</div>
                {metaLine ? (
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{metaLine}</div>
                ) : null}
              </div>
            </button>
            <div className="absolute top-2 right-2 z-20 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              <OutputItemActionsMenu
                item={item}
                threadId={props.threadId}
                canTrash={props.canTrashItem(item)}
                triggerVariant="secondary"
                onOpen={() => props.onOpen(item)}
                onOpenThread={() => {
                  if (props.threadId) props.onOpenThread(props.environmentId, props.threadId);
                }}
                {...(props.onOpenProject
                  ? { onOpenProject: () => props.onOpenProject!(item.projectKey) }
                  : {})}
                onTrash={() => props.onTrash(item)}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
