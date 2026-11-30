import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileDiffIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  ImageIcon,
  ListTreeIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  MousePointerSquareDashedIcon,
  PaperclipIcon,
  PenLineIcon,
  PlusIcon,
  PresentationIcon,
  SearchIcon,
  SparklesIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import type {
  ChatAttachment,
  ManagedPolicySummary,
  ModelSelection,
  OfficeHostApp,
  OfficeSelectionContext,
  ProjectId,
  ProviderInstanceId,
  RuntimeMode,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";

import type { OfficeModelFavorite, OfficeModelOption } from "../hosts/officeModelOptions.logic.ts";
import type { AddinStrings } from "../lib/i18n.ts";
import type { BridgeConnectionStatus } from "./ConnectionBar.tsx";
import { MarkdownMessage } from "./MarkdownMessage.tsx";
import type { OfficeCitationTarget } from "./markdownParser.logic.ts";
import { OfficeModelPicker } from "./OfficeModelPicker.tsx";
import { OfficeTooltip } from "./OfficeTooltip.tsx";
import {
  groupOperationsByMessage,
  InlineWorkLog,
  type OfficeOperationRecord,
} from "./OperationTimeline.tsx";
import {
  buildSelectionChipDisplay,
  classifyOfficeUploadFile,
  formatOfficeFileSize,
  OFFICE_MAX_ATTACHMENTS_PER_MESSAGE,
} from "./taskPaneComposer.logic.ts";

export interface TaskPaneMessageAttachment {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly sizeBytes: number;
}

export interface TaskPaneMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly phase?: "commentary" | "partial_answer" | "final_answer";
  readonly streaming?: boolean;
  readonly attachments?: ReadonlyArray<TaskPaneMessageAttachment>;
}

interface PendingComposerAttachment {
  readonly localId: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly kind: "image" | "file";
  readonly status: "uploading" | "ready" | "error";
  readonly uploaded?: ChatAttachment;
  readonly error?: string;
}

const ACCEPTED_ATTACHMENT_EXTENSIONS =
  ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.tsv,.txt,.md,.json,.xml,.html,.png,.jpg,.jpeg,.gif,.webp,image/*";

function hostIconPresentation(hostApp: OfficeHostApp) {
  switch (hostApp) {
    case "excel":
      return { Icon: FileSpreadsheetIcon, colorClass: "text-[var(--host-excel)]" };
    case "word":
      return { Icon: FileTextIcon, colorClass: "text-[var(--host-word)]" };
    case "powerpoint":
      return { Icon: PresentationIcon, colorClass: "text-[var(--host-ppt)]" };
  }
}

function quickPromptIcon(promptId: string) {
  switch (promptId) {
    case "audit":
      return SearchIcon;
    case "explain":
      return SparklesIcon;
    case "format":
      return Table2Icon;
    case "outline":
    case "deck-outline":
      return ListTreeIcon;
    case "polish":
    case "polish-slide":
      return PenLineIcon;
    case "review":
      return MessageSquarePlusIcon;
    case "notes":
      return FileTextIcon;
    default:
      return SparklesIcon;
  }
}

function CopyIconButton({
  text,
  strings,
}: {
  readonly text: string;
  readonly strings: AddinStrings;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <OfficeTooltip label={copied ? strings.copied : strings.copy}>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={copied ? strings.copied : strings.copy}
        className={`inline-flex size-[24px] cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--accent)] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] ${
          copied ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
        }`}
      >
        {copied ? (
          <CheckIcon aria-hidden="true" className="size-3 text-[var(--primary)]" />
        ) : (
          <CopyIcon aria-hidden="true" className="size-3" />
        )}
      </button>
    </OfficeTooltip>
  );
}

export function TaskPaneChat({
  hostApp,
  messages,
  operations,
  isRunning,
  status,
  errorMessage,
  selection,
  attachSelection,
  trackChangesDefault,
  providers,
  serverSettings,
  managedPolicy,
  boundProjectId,
  availableModels,
  selectedModel,
  serverDefaultModelSelection = null,
  modelFavorites,
  runtimeMode,
  strings,
  attachedBanner,
  onToggleAttachSelection,
  onToggleTrackChanges,
  onUploadAttachment,
  onDeleteAttachment,
  onSelectModel,
  onToggleFavoriteModel,
  onSelectRuntimeMode,
  onRefreshModelCatalog,
  onSend,
  onStop,
  onReconnect,
  onOpenSettings,
  onNavigate,
  onLoadAllSteps,
}: {
  readonly hostApp: OfficeHostApp;
  readonly messages: ReadonlyArray<TaskPaneMessage>;
  readonly operations: ReadonlyArray<OfficeOperationRecord>;
  readonly isRunning: boolean;
  readonly status: BridgeConnectionStatus;
  readonly errorMessage: string | null;
  readonly selection: OfficeSelectionContext | null;
  readonly attachSelection: boolean;
  readonly trackChangesDefault: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings | null;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly boundProjectId: ProjectId | null;
  readonly availableModels: ReadonlyArray<OfficeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly serverDefaultModelSelection?: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<OfficeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly strings: AddinStrings;
  readonly attachedBanner?: ReactNode;
  readonly onToggleAttachSelection: () => void;
  readonly onToggleTrackChanges: () => void;
  readonly onUploadAttachment: (file: File) => Promise<ChatAttachment>;
  readonly onDeleteAttachment: (attachmentId: string) => void;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onToggleFavoriteModel: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onSelectRuntimeMode: (mode: RuntimeMode) => void;
  readonly onRefreshModelCatalog?: () => void;
  readonly onSend: (text: string, attachments?: ReadonlyArray<ChatAttachment>) => void;
  readonly onStop: () => void;
  readonly onReconnect: () => void;
  readonly onOpenSettings: () => void;
  readonly onNavigate: (target: OfficeCitationTarget) => void;
  readonly onLoadAllSteps?: (entry: OfficeOperationRecord) => void;
}) {
  const [draft, setDraft] = useState("");
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [selectionPreviewOpen, setSelectionPreviewOpen] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<Array<PendingComposerAttachment>>(
    [],
  );
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentSeqRef = useRef(0);

  const connected = status === "connected";

  const { byMessageId, unanchored } = groupOperationsByMessage(messages, operations);
  const selectionChip = buildSelectionChipDisplay(selection, strings);
  const showSelectionPreview = selectionPreviewOpen && attachSelection && selectionChip !== null;

  const latestTextLength = messages[messages.length - 1]?.text.length ?? 0;
  const scrollTrigger = `${messages.length}:${latestTextLength}:${operations.length}:${isRunning ? 1 : 0}`;

  useEffect(() => {
    if (!pinnedToBottom || scrollTrigger.length === 0) return;
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [pinnedToBottom, scrollTrigger]);

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    setPinnedToBottom(distanceFromBottom < 48);
  };

  const scrollToBottom = () => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
    setPinnedToBottom(true);
  };

  const resizeTextarea = (element: HTMLTextAreaElement | null) => {
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(120, Math.max(34, element.scrollHeight))}px`;
  };

  const handleAddFiles = (fileList: FileList | ReadonlyArray<File>) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    setAttachmentNotice(null);

    const remainingSlots = OFFICE_MAX_ATTACHMENTS_PER_MESSAGE - pendingAttachments.length;
    if (remainingSlots <= 0) {
      setAttachmentNotice(strings.attachmentLimitError(OFFICE_MAX_ATTACHMENTS_PER_MESSAGE));
      return;
    }

    const accepted = incoming.slice(0, remainingSlots);
    if (incoming.length > remainingSlots) {
      setAttachmentNotice(strings.attachmentLimitError(OFFICE_MAX_ATTACHMENTS_PER_MESSAGE));
    }

    for (const file of accepted) {
      const classified = classifyOfficeUploadFile(file);
      if (!classified.ok) {
        setAttachmentNotice(
          classified.reason === "empty"
            ? strings.attachmentEmptyError
            : strings.attachmentTooLargeError(file.name, formatOfficeFileSize(classified.maxBytes)),
        );
        continue;
      }

      attachmentSeqRef.current += 1;
      const localId = `att-${attachmentSeqRef.current}`;
      const placeholder: PendingComposerAttachment = {
        localId,
        name: file.name || "attachment",
        sizeBytes: file.size,
        kind: classified.kind,
        status: "uploading",
      };
      setPendingAttachments((prev) => [...prev, placeholder]);

      void onUploadAttachment(file)
        .then((uploaded) => {
          setPendingAttachments((prev) => {
            const exists = prev.some((entry) => entry.localId === localId);
            if (!exists) {
              // User removed the chip while uploading; clean up the uploaded temp file.
              onDeleteAttachment(uploaded.id);
              return prev;
            }
            return prev.map((entry) =>
              entry.localId === localId ? { ...entry, status: "ready", uploaded } : entry,
            );
          });
        })
        .catch((err) => {
          const detail = err instanceof Error ? err.message : strings.attachmentFailed;
          setAttachmentNotice(detail);
          setPendingAttachments((prev) =>
            prev.map((entry) =>
              entry.localId === localId ? { ...entry, status: "error", error: detail } : entry,
            ),
          );
        });
    }
  };

  const handleRemoveAttachment = (localId: string) => {
    const existing = pendingAttachments.find((entry) => entry.localId === localId);
    setPendingAttachments((prev) => prev.filter((entry) => entry.localId !== localId));
    if (existing?.uploaded) {
      onDeleteAttachment(existing.uploaded.id);
    }
  };

  const readyAttachments = pendingAttachments
    .filter((entry): entry is PendingComposerAttachment & { readonly uploaded: ChatAttachment } =>
      Boolean(entry.status === "ready" && entry.uploaded),
    )
    .map((entry) => entry.uploaded);
  const hasUploadingAttachments = pendingAttachments.some((entry) => entry.status === "uploading");

  const submit = () => {
    const trimmed = draft.trim();
    if (
      (!trimmed && readyAttachments.length === 0) ||
      !connected ||
      isRunning ||
      hasUploadingAttachments
    ) {
      return;
    }
    onSend(trimmed, readyAttachments);
    setDraft("");
    setPendingAttachments([]);
    setAttachmentNotice(null);
    setSelectionPreviewOpen(false);
    setPinnedToBottom(true);
    if (textareaRef.current) {
      textareaRef.current.style.height = "34px";
    }
  };

  const quickPrompts = strings.quickPrompts[hostApp];
  const { Icon: HostIcon, colorClass: hostIconColor } = hostIconPresentation(hostApp);
  const lastMessage = messages[messages.length - 1];
  const hasRunningOperation = operations.some((op) => op.status === "running");
  const lastMessageIsStreaming =
    lastMessage?.role === "assistant" && lastMessage.streaming === true;
  const canSend =
    connected &&
    !isRunning &&
    !hasUploadingAttachments &&
    (draft.trim().length > 0 || readyAttachments.length > 0);
  const canAttachMore =
    connected && !isRunning && pendingAttachments.length < OFFICE_MAX_ATTACHMENTS_PER_MESSAGE;

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={(event) => {
        if (!canAttachMore) return;
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(event) => {
        if (!canAttachMore) return;
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (!dragActive) return;
        event.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setDragActive(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        if (!canAttachMore) return;
        if (event.dataTransfer.files.length > 0) {
          handleAddFiles(event.dataTransfer.files);
        }
      }}
    >
      {dragActive && (
        <div
          data-office-drop-overlay="true"
          className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-[16px] border-2 border-dashed border-[var(--primary)]/55 bg-[var(--primary)]/[0.04]"
        >
          <div
            role="status"
            className="surface-glass flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--foreground)]"
          >
            <PaperclipIcon aria-hidden="true" className="size-4 text-[var(--primary)]" />
            <span>{strings.dropFilesToAttach}</span>
          </div>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex flex-1 flex-col overflow-y-auto px-3.5 pb-4 pt-4"
      >
        {messages.length === 0 ? (
          <div className="my-auto flex flex-col gap-6 py-4">
            <div className="flex flex-col items-center gap-2 text-center">
              <span className="inline-flex size-9 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--card)]">
                <HostIcon aria-hidden="true" className={`size-4.5 ${hostIconColor}`} />
              </span>
              <h2 className="m-0 pt-0.5 text-[18px] font-normal tracking-[-0.02em] text-[var(--foreground)]">
                {strings.heroTitle[hostApp]}
              </h2>
              <p className="m-0 max-w-[300px] text-balance text-[12px] leading-[1.55] text-[var(--muted-foreground)]">
                {strings.heroDescription[hostApp]}
              </p>
            </div>

            <section aria-label={strings.ideasHeading} className="flex flex-col">
              <div className="mb-1.5 px-2.5 text-[11.5px] font-medium text-[var(--muted-foreground)]/75">
                {strings.ideasHeading}
              </div>
              <div className="flex flex-col gap-0.5">
                {quickPrompts.map((item) => {
                  const PromptIcon = quickPromptIcon(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() => {
                        if (!connected) {
                          onOpenSettings();
                          return;
                        }
                        onSend(item.prompt);
                      }}
                      className="group flex w-full cursor-pointer items-center gap-3 rounded-[12px] px-2.5 py-2 text-left transition-colors outline-none hover:bg-[var(--accent)]/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] disabled:pointer-events-none disabled:opacity-50"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--card)]/85 text-[var(--muted-foreground)] transition-colors group-hover:border-[var(--border)] group-hover:bg-[var(--card)] group-hover:text-[var(--foreground)]">
                        <PromptIcon aria-hidden="true" className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--foreground)]/85 transition-colors group-hover:text-[var(--foreground)]">
                        {item.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {messages.map((message, index) => {
              const anchoredOps = byMessageId.get(message.id) ?? [];

              if (message.role === "user") {
                return (
                  <div key={message.id} className="group flex flex-col gap-1">
                    {message.attachments && message.attachments.length > 0 && (
                      <div className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-1.5">
                        {message.attachments.map((att) => (
                          <span
                            key={att.id}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--message-surface)] px-2.5 py-1 text-[11.5px] text-[var(--muted-foreground)]"
                          >
                            {att.type === "image" ? (
                              <ImageIcon aria-hidden="true" className="size-3.5 shrink-0" />
                            ) : (
                              <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" />
                            )}
                            <span className="truncate font-medium text-[var(--foreground)]">
                              {att.name}
                            </span>
                            <span className="shrink-0 tabular-nums text-[10.5px] opacity-75">
                              {formatOfficeFileSize(att.sizeBytes)}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                    {message.text.length > 0 && (
                      <>
                        <div className="ml-auto w-fit max-w-[84%] whitespace-pre-wrap break-words rounded-2xl bg-[var(--message-surface)] px-3.5 py-2.5 text-[13px] leading-[1.55] text-[var(--foreground)]">
                          {message.text}
                        </div>
                        <div className="flex justify-end pr-0.5">
                          <CopyIconButton text={message.text} strings={strings} />
                        </div>
                      </>
                    )}
                    {anchoredOps.length > 0 && (
                      <InlineWorkLog
                        operations={anchoredOps}
                        strings={strings}
                        onNavigate={onNavigate}
                        {...(onLoadAllSteps ? { onLoadAllSteps } : {})}
                      />
                    )}
                  </div>
                );
              }

              const hasText = message.text.trim().length > 0;
              if (!hasText && !message.streaming && anchoredOps.length === 0) {
                return null;
              }

              const nextMessage = messages[index + 1];
              const isLastAssistantInTurn =
                (nextMessage === undefined && !isRunning) || nextMessage?.role === "user";
              const isCommentary = message.phase === "commentary";
              const showFooter =
                message.streaming ||
                (isLastAssistantInTurn && !isCommentary && anchoredOps.length === 0 && hasText);

              return (
                <div key={message.id} className="group flex flex-col gap-1.5">
                  {hasText && (
                    <MarkdownMessage
                      text={message.text}
                      strings={strings}
                      onNavigate={onNavigate}
                    />
                  )}
                  {anchoredOps.length > 0 && (
                    <InlineWorkLog
                      operations={anchoredOps}
                      strings={strings}
                      onNavigate={onNavigate}
                      {...(onLoadAllSteps ? { onLoadAllSteps } : {})}
                    />
                  )}
                  {showFooter && (
                    <div className="flex items-center gap-1 pt-0.5">
                      {message.streaming ? (
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--secondary-label)]">
                          <Loader2Icon aria-hidden="true" className="size-3 animate-spin" />
                          <span className="live-tool-shine">{strings.working}</span>
                        </span>
                      ) : (
                        <CopyIconButton text={message.text} strings={strings} />
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {unanchored.length > 0 && (
              <InlineWorkLog
                operations={unanchored}
                strings={strings}
                onNavigate={onNavigate}
                {...(onLoadAllSteps ? { onLoadAllSteps } : {})}
              />
            )}

            {isRunning && !hasRunningOperation && !lastMessageIsStreaming && (
              <div className="inline-flex items-center gap-1.5 py-0.5 text-[12px] text-[var(--secondary-label)]">
                <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
                <span className="live-tool-shine">{strings.working}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {!pinnedToBottom && messages.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[108px] z-20 flex justify-center">
          <button
            type="button"
            onPointerDown={(event) => event.preventDefault()}
            onClick={scrollToBottom}
            className="surface-glass pointer-events-auto inline-flex h-[26px] cursor-pointer items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-[var(--foreground)] outline-none transition-all hover:border-[var(--border)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
          >
            <ChevronDownIcon
              aria-hidden="true"
              className="size-3.5 text-[var(--muted-foreground)]"
            />
            <span>{strings.scrollToBottom}</span>
          </button>
        </div>
      )}

      {/* Floating Composer Dock with Banners */}
      <div className="shrink-0 bg-gradient-to-b from-transparent via-[var(--background)]/92 to-[var(--background)] px-3 pb-3 pt-1">
        {attachedBanner ? (
          attachedBanner
        ) : errorMessage ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-[14px] border border-[var(--destructive)]/28 bg-[var(--destructive-surface)] px-3 py-2 text-[11.5px] text-[var(--destructive-foreground)] shadow-[var(--shadow-composer)]">
            <span className="min-w-0 flex-1 break-words leading-[1.45]">{errorMessage}</span>
            {status === "error" && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex h-[24px] shrink-0 cursor-pointer items-center rounded-[6px] border border-[var(--destructive)]/30 bg-[var(--popover)] px-2 text-[11px] font-medium text-[var(--foreground)] transition-all hover:bg-[var(--accent)] active:scale-[0.97]"
              >
                {strings.connectionSettings}
              </button>
            )}
          </div>
        ) : status !== "connected" ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--card)]/90 px-3 py-2 text-[11.5px] text-[var(--muted-foreground)] shadow-[var(--shadow-composer)]">
            <span className="inline-flex min-w-0 items-center gap-2">
              <span className="size-1.5 shrink-0 rounded-full bg-[var(--warning)] office-live-pulse" />
              <span className="truncate">{strings.reconnectingNotice}</span>
            </span>
            <button
              type="button"
              onClick={onReconnect}
              className="inline-flex h-[24px] shrink-0 cursor-pointer items-center rounded-[6px] border border-[var(--input)] bg-[var(--popover)] px-2 text-[11px] font-medium text-[var(--foreground)] transition-all hover:bg-[var(--accent)] active:scale-[0.97]"
            >
              {strings.retry}
            </button>
          </div>
        ) : null}

        <div
          className={`composer-glass relative z-10 flex flex-col gap-2 rounded-[22px] px-3.5 pb-2.5 pt-3 transition-colors ${
            dragActive ? "ring-1 ring-inset ring-[var(--primary)]/70" : ""
          }`}
        >
          {(selectionChip || pendingAttachments.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {selectionChip &&
                (attachSelection ? (
                  <div className="inline-flex h-[26px] max-w-full items-center rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--primary-surface)] text-[11px] font-medium text-[var(--foreground)]">
                    <button
                      type="button"
                      onClick={() => {
                        if (selectionChip.hasRichPreview) {
                          setSelectionPreviewOpen((prev) => !prev);
                        } else {
                          onToggleAttachSelection();
                        }
                      }}
                      aria-expanded={
                        selectionChip.hasRichPreview ? showSelectionPreview : undefined
                      }
                      aria-label={strings.selectionPreviewTitle}
                      className="inline-flex h-full min-w-0 cursor-pointer items-center gap-1 pl-2 pr-1 transition-opacity hover:opacity-80"
                    >
                      <MousePointerSquareDashedIcon
                        aria-hidden="true"
                        className="size-3 shrink-0 text-[var(--muted-foreground)]"
                      />
                      <span className="truncate tabular-nums text-[11px]">
                        {selectionChip.label}
                      </span>
                      {selectionChip.detail && (
                        <span className="shrink-0 tabular-nums text-[10.5px] font-normal text-[var(--muted-foreground)]">
                          {selectionChip.detail}
                        </span>
                      )}
                      {selectionChip.hasRichPreview && (
                        <ChevronDownIcon
                          aria-hidden="true"
                          className={`size-2.5 shrink-0 opacity-65 transition-transform duration-150 ${
                            showSelectionPreview ? "rotate-180" : ""
                          }`}
                        />
                      )}
                    </button>
                    <OfficeTooltip label={strings.selectionIncludedAria}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectionPreviewOpen(false);
                          onToggleAttachSelection();
                        }}
                        aria-label={strings.selectionIncludedAria}
                        className="inline-flex h-full cursor-pointer items-center pr-1.5 pl-0.5 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
                      >
                        <XIcon aria-hidden="true" className="size-2.5 shrink-0" />
                      </button>
                    </OfficeTooltip>
                  </div>
                ) : (
                  <OfficeTooltip label={strings.selectionPausedAria}>
                    <button
                      type="button"
                      onClick={onToggleAttachSelection}
                      aria-pressed={false}
                      aria-label={strings.selectionPausedAria}
                      className="inline-flex h-[26px] max-w-full cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-transparent bg-[var(--muted)] px-2 text-[11px] font-medium text-[var(--muted-foreground)] line-through opacity-75 transition-opacity hover:opacity-100"
                    >
                      <MousePointerSquareDashedIcon
                        aria-hidden="true"
                        className="size-3 shrink-0"
                      />
                      <span className="truncate tabular-nums text-[11px]">
                        {selectionChip.label}
                      </span>
                      {selectionChip.detail && (
                        <span className="shrink-0 tabular-nums text-[10.5px] opacity-80">
                          {selectionChip.detail}
                        </span>
                      )}
                    </button>
                  </OfficeTooltip>
                ))}

              {pendingAttachments.map((att) => (
                <span
                  key={att.localId}
                  className={`inline-flex h-[26px] max-w-[180px] items-center gap-1.5 rounded-[var(--control-radius)] border px-2 text-[11px] font-medium ${
                    att.status === "error"
                      ? "border-[var(--destructive)]/30 bg-[var(--destructive-surface)] text-[var(--destructive-foreground)]"
                      : "border-[var(--border)] bg-[var(--muted)]/80 text-[var(--foreground)]"
                  }`}
                >
                  {att.status === "uploading" ? (
                    <Loader2Icon
                      aria-hidden="true"
                      className="size-3 shrink-0 animate-spin text-[var(--muted-foreground)]"
                    />
                  ) : att.status === "error" ? (
                    <AlertCircleIcon aria-hidden="true" className="size-3 shrink-0" />
                  ) : att.kind === "image" ? (
                    <ImageIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-[var(--muted-foreground)]"
                    />
                  ) : (
                    <FileTextIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-[var(--muted-foreground)]"
                    />
                  )}
                  <span className="min-w-0 truncate">{att.name}</span>
                  {att.status === "ready" && (
                    <span className="shrink-0 tabular-nums text-[10px] font-normal text-[var(--muted-foreground)]">
                      {formatOfficeFileSize(att.sizeBytes)}
                    </span>
                  )}
                  <OfficeTooltip label={strings.attachmentRemoveAria}>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(att.localId)}
                      aria-label={strings.attachmentRemoveAria}
                      className="inline-flex shrink-0 cursor-pointer items-center opacity-65 transition-opacity hover:opacity-100"
                    >
                      <XIcon aria-hidden="true" className="size-2.5" />
                    </button>
                  </OfficeTooltip>
                </span>
              ))}
            </div>
          )}

          {showSelectionPreview && (
            <div className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)]/85 px-3 py-2 text-[11.5px] leading-[1.45]">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium text-[var(--foreground)]">
                  {strings.selectionPreviewTitle}
                  {selectionChip.previewMeta && (
                    <span className="ml-1.5 tabular-nums text-[10.5px] font-normal text-[var(--muted-foreground)]">
                      {selectionChip.previewMeta}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectionPreviewOpen(false);
                    onToggleAttachSelection();
                  }}
                  className="shrink-0 cursor-pointer text-[11px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
                >
                  {strings.selectionPreviewPause}
                </button>
              </div>
              {selectionChip.headerPreview && (
                <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                  <span className="font-medium">{strings.selectionPreviewHeaderLabel}:</span>{" "}
                  {selectionChip.headerPreview}
                </div>
              )}
              {selectionChip.textExcerpt ? (
                <p className="m-0 line-clamp-3 break-words text-[11.5px] text-[var(--foreground)]/90">
                  {selectionChip.textExcerpt}
                </p>
              ) : (
                <p className="m-0 italic text-[11px] text-[var(--muted-foreground)]">
                  {strings.selectionPreviewEmpty}
                </p>
              )}
            </div>
          )}

          {attachmentNotice && (
            <div className="flex items-center justify-between gap-2 rounded-[var(--control-radius)] border border-[var(--destructive)]/28 bg-[var(--destructive-surface)] px-2.5 py-1.5 text-[11px] text-[var(--destructive-foreground)]">
              <span className="min-w-0 flex-1 break-words">{attachmentNotice}</span>
              <button
                type="button"
                onClick={() => setAttachmentNotice(null)}
                aria-label={strings.close}
                className="shrink-0 cursor-pointer opacity-75 hover:opacity-100"
              >
                <XIcon aria-hidden="true" className="size-3" />
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPTED_ATTACHMENT_EXTENSIONS}
            className="hidden"
            onChange={(event) => {
              if (event.target.files && event.target.files.length > 0) {
                handleAddFiles(event.target.files);
              }
              event.target.value = "";
            }}
          />

          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              resizeTextarea(event.currentTarget);
            }}
            onPaste={(event) => {
              if (!canAttachMore) return;
              const fromFiles = event.clipboardData?.files
                ? Array.from(event.clipboardData.files)
                : [];
              const pastedFiles =
                fromFiles.length > 0
                  ? fromFiles
                  : Array.from(event.clipboardData?.items ?? [])
                      .filter((item) => item.kind === "file")
                      .map((item) => item.getAsFile())
                      .filter((file): file is File => file !== null);
              if (pastedFiles.length === 0) return;
              const hasImage = pastedFiles.some((file) => file.type.startsWith("image/"));
              if (!hasImage && (event.clipboardData?.getData("text/plain") ?? "") !== "") {
                return;
              }
              event.preventDefault();
              handleAddFiles(pastedFiles);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder={strings.composerPlaceholder[hostApp]}
            disabled={!connected}
            className="min-h-[34px] max-h-[120px] w-full resize-none bg-transparent px-0.5 py-0.5 text-[13px] leading-[1.45] text-[var(--foreground)] placeholder:text-[var(--placeholder)] focus:outline-none disabled:opacity-65"
          />

          <div className="flex items-center justify-between gap-1.5 pt-0.5">
            <div className="flex shrink-0 items-center gap-1">
              <OfficeTooltip label={strings.attachFileAria}>
                <button
                  type="button"
                  disabled={!canAttachMore}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={strings.attachFileAria}
                  className="-ml-1 inline-flex size-[28px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--control-radius)] text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--foreground)]/[0.08] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] disabled:pointer-events-none disabled:opacity-45"
                >
                  <PlusIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
                </button>
              </OfficeTooltip>

              {hostApp === "word" && (
                <OfficeTooltip
                  label={
                    trackChangesDefault ? strings.trackChangesOnAria : strings.trackChangesOffAria
                  }
                >
                  <button
                    type="button"
                    onClick={onToggleTrackChanges}
                    aria-pressed={trackChangesDefault}
                    aria-label={
                      trackChangesDefault ? strings.trackChangesOnAria : strings.trackChangesOffAria
                    }
                    className={`inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--control-radius)] px-2 text-[11.5px] font-medium outline-none transition-all active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] ${
                      trackChangesDefault
                        ? "bg-[var(--foreground)]/[0.09] text-[var(--foreground)] hover:bg-[var(--foreground)]/[0.13]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--foreground)]/[0.08] hover:text-[var(--foreground)]"
                    }`}
                  >
                    <FileDiffIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span>{strings.trackChangesLabel}</span>
                  </button>
                </OfficeTooltip>
              )}
            </div>

            <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
              {(providers.length > 0 || availableModels.length > 0) && (
                <OfficeModelPicker
                  providers={providers}
                  serverSettings={serverSettings}
                  managedPolicy={managedPolicy}
                  boundProjectId={boundProjectId}
                  availableModels={availableModels}
                  selectedModel={selectedModel}
                  serverDefaultModelSelection={serverDefaultModelSelection}
                  modelFavorites={modelFavorites}
                  runtimeMode={runtimeMode}
                  disabled={!connected || isRunning}
                  strings={strings}
                  onSelectModel={onSelectModel}
                  onToggleFavoriteModel={onToggleFavoriteModel}
                  onSelectRuntimeMode={onSelectRuntimeMode}
                  {...(onRefreshModelCatalog ? { onRefreshModelCatalog } : {})}
                />
              )}

              {isRunning ? (
                <OfficeTooltip label={strings.stopRun}>
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label={strings.stopRun}
                    className="inline-flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--destructive)]/90 text-white shadow-xs outline-none transition-all hover:bg-[var(--destructive)] active:scale-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <rect x="2" y="2" width="8" height="8" rx="1.5" />
                    </svg>
                  </button>
                </OfficeTooltip>
              ) : (
                <OfficeTooltip label={strings.sendMessage}>
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!canSend}
                    aria-label={strings.sendMessage}
                    className={`inline-flex size-[32px] shrink-0 items-center justify-center rounded-full outline-none transition-all focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] ${
                      canSend
                        ? "cursor-pointer bg-[var(--message-action)] text-[var(--message-action-foreground)] shadow-xs hover:bg-[var(--message-action-hover)] active:scale-95"
                        : "bg-[var(--muted)] text-[var(--muted-foreground)]/55 dark:bg-[var(--foreground)]/10 dark:text-[var(--muted-foreground)]/50"
                    }`}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </OfficeTooltip>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
