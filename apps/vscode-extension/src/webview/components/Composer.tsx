import type {
  ChatAttachment,
  ManagedPolicySummary,
  ModelSelection,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerProvider,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  Code2Icon,
  FileCode2Icon,
  FileTextIcon,
  FolderSearchIcon,
  ImageIcon,
  ListTodoIcon,
  Loader2Icon,
  PaperclipIcon,
  PlusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import type {
  EditorContextSnapshot,
  MentionCandidate,
  SkillSummary,
  TokenUsageView,
  VscodeModelFavorite,
  VscodeModelOption,
} from "../../shared/protocol.ts";
import {
  applyComposerTriggerReplacement,
  detectComposerTrigger,
  filterSlashActions,
  type ComposerTrigger,
  type SlashActionItem,
} from "../composer.logic.ts";
import type { VscodeStrings } from "../i18n.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { Tooltip } from "./Tooltip.tsx";

export interface PendingAttachmentItem {
  readonly requestId: string;
  readonly name: string;
  readonly type: "image" | "file";
  readonly status: "uploading" | "ready" | "error";
  readonly attachment?: ChatAttachment;
  readonly error?: string;
}

function ContextRingGauge({
  tokenUsage,
  strings,
}: {
  readonly tokenUsage: TokenUsageView | null;
  readonly strings: VscodeStrings;
}) {
  const percent = tokenUsage?.percent ?? 0;
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference;
  const strokeColor =
    percent >= 85
      ? "var(--destructive)"
      : percent >= 65
        ? "var(--warning)"
        : "var(--muted-foreground)";

  const label = tokenUsage
    ? strings.contextUsageTooltip(tokenUsage.usedTokens, tokenUsage.maxTokens)
    : strings.contextUsage;

  return (
    <Tooltip label={label} align="end">
      <span
        aria-label={label}
        className="inline-flex size-6 items-center justify-center rounded-full text-[var(--muted-foreground)]"
      >
        <svg aria-hidden="true" viewBox="0 0 18 18" className="size-4 -rotate-90">
          <circle
            cx="9"
            cy="9"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            opacity="0.22"
          />
          {tokenUsage && (
            <circle
              cx="9"
              cy="9"
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth="1.6"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              strokeLinecap="round"
            />
          )}
        </svg>
      </span>
    </Tooltip>
  );
}

export function Composer({
  text,
  onTextChange,
  includeSelection,
  onToggleIncludeSelection,
  mentionPaths,
  onAddMentionPath,
  onRemoveMentionPath,
  attachments,
  onUploadFile,
  onRemoveAttachment,
  activeEditor,
  mentionResults,
  onSearchMentions,
  onPickWorkspaceFile,
  skills,
  providers,
  managedPolicy,
  availableModels,
  selectedModel,
  modelFavorites,
  runtimeMode,
  interactionMode,
  tokenUsage,
  isRunning,
  disabled,
  strings,
  textareaRef,
  onSelectModel,
  onToggleFavorite,
  onSelectRuntimeMode,
  onSelectInteractionMode,
  onRefreshModels,
  onBuiltinSlashAction,
  onSend,
  onStop,
}: {
  readonly text: string;
  readonly onTextChange: (next: string) => void;
  readonly includeSelection: boolean;
  readonly onToggleIncludeSelection: () => void;
  readonly mentionPaths: ReadonlyArray<string>;
  readonly onAddMentionPath: (relativePath: string) => void;
  readonly onRemoveMentionPath: (relativePath: string) => void;
  readonly attachments: ReadonlyArray<PendingAttachmentItem>;
  readonly onUploadFile: (file: File) => void;
  readonly onRemoveAttachment: (requestId: string) => void;
  readonly activeEditor: EditorContextSnapshot | null;
  readonly mentionResults: ReadonlyArray<MentionCandidate>;
  readonly onSearchMentions: (query: string) => void;
  readonly onPickWorkspaceFile: () => void;
  readonly skills: ReadonlyArray<SkillSummary>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly managedPolicy: ManagedPolicySummary | null;
  readonly availableModels: ReadonlyArray<VscodeModelOption>;
  readonly selectedModel: ModelSelection | null;
  readonly modelFavorites: ReadonlyArray<VscodeModelFavorite>;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly tokenUsage: TokenUsageView | null;
  readonly isRunning: boolean;
  readonly disabled: boolean;
  readonly strings: VscodeStrings;
  readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onToggleFavorite: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onSelectRuntimeMode: (mode: RuntimeMode) => void;
  readonly onSelectInteractionMode: (mode: ProviderInteractionMode) => void;
  readonly onRefreshModels: () => void;
  readonly onBuiltinSlashAction: (actionId: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
}) {
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = text.length === 0 ? "38px" : `${Math.min(el.scrollHeight, 160)}px`;
  }, [text, textareaRef]);

  useEffect(() => {
    if (!attachMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(event.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [attachMenuOpen]);

  const slashItems =
    trigger?.kind === "slash" ? filterSlashActions(trigger.query, skills, strings) : [];
  const activePopoverCount =
    trigger?.kind === "mention"
      ? mentionResults.length
      : trigger?.kind === "slash"
        ? slashItems.length
        : 0;

  const updateTriggerFromInput = (nextText: string, cursorPos: number) => {
    const nextTrigger = detectComposerTrigger(nextText, cursorPos);
    setTrigger(nextTrigger);
    setHighlightIndex(0);
    if (nextTrigger?.kind === "mention") {
      onSearchMentions(nextTrigger.query);
    }
  };

  const acceptMention = (candidate: MentionCandidate) => {
    if (!trigger) return;
    const replaced = applyComposerTriggerReplacement({
      text,
      trigger,
      replacement: `@${candidate.relativePath}`,
    });
    onTextChange(replaced.nextText);
    onAddMentionPath(candidate.relativePath);
    setTrigger(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.nextCursor, replaced.nextCursor);
      }
    });
  };

  const acceptSlashAction = (action: SlashActionItem) => {
    if (!trigger) return;
    if (action.kind === "builtin") {
      const stripped = applyComposerTriggerReplacement({
        text,
        trigger,
        replacement: "",
      });
      onTextChange(stripped.nextText.trimStart());
      setTrigger(null);
      onBuiltinSlashAction(action.id);
      return;
    }
    const replaced = applyComposerTriggerReplacement({
      text,
      trigger,
      replacement: action.command,
    });
    onTextChange(replaced.nextText);
    setTrigger(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(replaced.nextCursor, replaced.nextCursor);
      }
    });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger && activePopoverCount > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightIndex((idx) => (idx + 1) % activePopoverCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightIndex((idx) => (idx - 1 + activePopoverCount) % activePopoverCount);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        if (trigger.kind === "mention") {
          const picked = mentionResults[highlightIndex];
          if (picked) acceptMention(picked);
        } else {
          const picked = slashItems[highlightIndex];
          if (picked) acceptSlashAction(picked);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setTrigger(null);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const uploading = attachments.some((a) => a.status === "uploading");
      if (
        !disabled &&
        !uploading &&
        (text.trim().length > 0 || attachments.some((a) => a.status === "ready"))
      ) {
        onSend();
      }
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          onUploadFile(file);
        }
      }
    }
  };

  const hasReadyUpload = attachments.some((a) => a.status === "ready");
  const isUploading = attachments.some((a) => a.status === "uploading");
  const canSend = !disabled && !isUploading && (text.trim().length > 0 || hasReadyUpload);

  const selectionChipLabel = activeEditor
    ? activeEditor.selectionText && activeEditor.startLine && activeEditor.endLine
      ? `${activeEditor.fileName}:${activeEditor.startLine}-${activeEditor.endLine}`
      : activeEditor.fileName
    : null;

  return (
    <div className="shrink-0 bg-gradient-to-t from-[var(--background)] via-[var(--background)] to-transparent px-3 pt-2 pb-3">
      <div className="relative mx-auto w-full max-w-[760px]">
        {trigger && activePopoverCount > 0 && (
          <div className="anywork-popover absolute right-0 bottom-full left-0 z-40 mb-2 max-h-[210px] overflow-y-auto rounded-[12px] p-1">
            {trigger.kind === "mention" &&
              mentionResults.map((item, idx) => (
                <button
                  key={`${item.kind}:${item.relativePath}:${item.startLine ?? 0}`}
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    acceptMention(item);
                  }}
                  className={`flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] ${
                    idx === highlightIndex ? "bg-[var(--accent)]" : "hover:bg-[var(--accent)]"
                  }`}
                >
                  {item.kind === "active_selection" ? (
                    <Code2Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
                    />
                  ) : (
                    <FileCode2Icon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-[var(--muted-foreground)]"
                    />
                  )}
                  <span className="shrink-0 font-medium text-[var(--foreground)]">
                    {item.label}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--muted-foreground)]">
                    {item.detail}
                  </span>
                </button>
              ))}

            {trigger.kind === "slash" &&
              slashItems.map((action, idx) => (
                <button
                  key={action.id}
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    acceptSlashAction(action);
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] ${
                    idx === highlightIndex ? "bg-[var(--accent)]" : "hover:bg-[var(--accent)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 font-mono font-medium text-[var(--foreground)]">
                      {action.command}
                    </span>
                    <span className="truncate text-[11.5px] text-[var(--muted-foreground)]">
                      {action.description}
                    </span>
                  </div>
                  {action.badge && (
                    <span className="shrink-0 rounded-[4px] bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                      {action.badge}
                    </span>
                  )}
                </button>
              ))}
          </div>
        )}

        <div className="anywork-composer @container relative rounded-[18px] px-3.5 pt-3 pb-2.5">
          {(selectionChipLabel || mentionPaths.length > 0 || attachments.length > 0) && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              {selectionChipLabel && (
                <button
                  type="button"
                  onClick={onToggleIncludeSelection}
                  className={`inline-flex max-w-[200px] cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] transition-colors ${
                    includeSelection
                      ? "bg-[var(--secondary)] text-[var(--foreground)]/90 hover:bg-[var(--accent)]"
                      : "border border-dashed border-[var(--border)] bg-transparent text-[var(--muted-foreground)] opacity-60 hover:opacity-100"
                  }`}
                >
                  {activeEditor?.selectionText ? (
                    <Code2Icon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                  ) : (
                    <FileCode2Icon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
                  )}
                  <span className="truncate">{selectionChipLabel}</span>
                </button>
              )}

              {mentionPaths.map((rel) => (
                <span
                  key={rel}
                  className="inline-flex max-w-[200px] items-center gap-1 rounded-full bg-[var(--secondary)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]/90"
                >
                  <FileTextIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-[var(--muted-foreground)]"
                  />
                  <span className="truncate">{rel}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveMentionPath(rel)}
                    aria-label={strings.removeItem(rel)}
                    className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded-full text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <XIcon aria-hidden="true" className="size-2.5" />
                  </button>
                </span>
              ))}

              {attachments.map((att) => (
                <span
                  key={att.requestId}
                  className={`inline-flex max-w-[190px] items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${
                    att.status === "error"
                      ? "bg-[var(--destructive-surface)] text-[var(--destructive)]"
                      : "bg-[var(--secondary)] text-[var(--foreground)]/90"
                  }`}
                >
                  {att.status === "uploading" ? (
                    <Loader2Icon aria-hidden="true" className="size-3 shrink-0 animate-spin" />
                  ) : att.type === "image" ? (
                    <ImageIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-[var(--muted-foreground)]"
                    />
                  ) : (
                    <PaperclipIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-[var(--muted-foreground)]"
                    />
                  )}
                  <span className="truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.requestId)}
                    aria-label={strings.removeItem(att.name)}
                    className="inline-flex size-3.5 cursor-pointer items-center justify-center rounded text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <XIcon aria-hidden="true" className="size-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={disabled}
            onChange={(event) => {
              onTextChange(event.target.value);
              updateTriggerFromInput(
                event.target.value,
                event.target.selectionStart ?? event.target.value.length,
              );
            }}
            onClick={(event) =>
              updateTriggerFromInput(
                event.currentTarget.value,
                event.currentTarget.selectionStart ?? event.currentTarget.value.length,
              )
            }
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={strings.composerPlaceholder}
            className="max-h-[160px] min-h-[38px] w-full resize-none border-0 bg-transparent p-0 text-[13px] leading-[1.5] text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)] disabled:opacity-50"
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              const files = event.target.files;
              if (files) {
                for (const file of files) {
                  onUploadFile(file);
                }
              }
              event.target.value = "";
            }}
          />

          <div className="mt-1.5 flex min-w-0 items-center justify-between gap-1">
            <div className="flex min-w-0 flex-1 items-center gap-0.5">
              <div ref={attachMenuRef} className="relative shrink-0">
                <Tooltip label={strings.attach} align="start" disabled={attachMenuOpen}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setAttachMenuOpen((prev) => !prev)}
                    aria-label={strings.attach}
                    aria-expanded={attachMenuOpen}
                    className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-45"
                  >
                    <PlusIcon aria-hidden="true" className="size-4" />
                  </button>
                </Tooltip>

                {attachMenuOpen && (
                  <div className="anywork-popover absolute bottom-full left-0 z-50 mb-2 w-[min(210px,calc(100vw-40px))] rounded-[12px] p-1">
                    {activeEditor && (
                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          onAddMentionPath(activeEditor.relativePath);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                      >
                        <FileCode2Icon
                          aria-hidden="true"
                          className="size-3.5 text-[var(--muted-foreground)]"
                        />
                        <span className="truncate">{strings.attachActiveFile}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        onPickWorkspaceFile();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                    >
                      <FolderSearchIcon
                        aria-hidden="true"
                        className="size-3.5 text-[var(--muted-foreground)]"
                      />
                      <span>{strings.pickWorkspaceFile}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--accent)]"
                    >
                      <PaperclipIcon
                        aria-hidden="true"
                        className="size-3.5 text-[var(--muted-foreground)]"
                      />
                      <span>{strings.uploadFileOrImage}</span>
                    </button>
                  </div>
                )}
              </div>

              <ModelPicker
                providers={providers}
                managedPolicy={managedPolicy}
                availableModels={availableModels}
                selectedModel={selectedModel}
                modelFavorites={modelFavorites}
                runtimeMode={runtimeMode}
                disabled={disabled}
                strings={strings}
                onSelectModel={onSelectModel}
                onToggleFavorite={onToggleFavorite}
                onSelectRuntimeMode={onSelectRuntimeMode}
                onRefreshModels={onRefreshModels}
              />

              <Tooltip label={interactionMode === "plan" ? strings.planMode : strings.defaultMode}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onSelectInteractionMode(interactionMode === "plan" ? "default" : "plan")
                  }
                  aria-pressed={interactionMode === "plan"}
                  aria-label={strings.planMode}
                  className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] px-1.5 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                    interactionMode === "plan"
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                  }`}
                >
                  <ListTodoIcon aria-hidden="true" className="size-3 shrink-0" />
                  <span className="hidden @[340px]:inline">{strings.planMode}</span>
                </button>
              </Tooltip>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <ContextRingGauge tokenUsage={tokenUsage} strings={strings} />

              {isRunning ? (
                <Tooltip label={strings.stop} align="end">
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label={strings.stop}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-[var(--destructive-surface)] text-[var(--destructive)] transition-opacity hover:opacity-85"
                  >
                    <SquareIcon aria-hidden="true" className="size-3 fill-current" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip label={strings.send} align="end">
                  <button
                    type="button"
                    disabled={!canSend}
                    onClick={onSend}
                    aria-label={strings.send}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:bg-[var(--secondary)] disabled:text-[var(--muted-foreground)]"
                  >
                    <ArrowRightIcon aria-hidden="true" className="size-3.5" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
