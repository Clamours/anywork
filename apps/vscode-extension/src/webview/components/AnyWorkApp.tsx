import { useEffect, useRef, useState } from "react";

import type {
  EditorContextSnapshot,
  ExtensionStateSnapshot,
  MentionCandidate,
  PaneKind,
} from "../../shared/protocol.ts";
import { resolveComposerPrefillAction } from "../composer.logic.ts";
import { getVscodeStrings } from "../i18n.ts";
import {
  detectInitialPaneKind,
  persistWebviewPanelState,
  postToExtension,
  subscribeExtensionMessages,
} from "../vscodeApi.ts";
import { ApprovalPromptCard } from "./ApprovalPromptCard.tsx";
import { Composer, type PendingAttachmentItem } from "./Composer.tsx";
import { ConnectionOverlay } from "./ConnectionOverlay.tsx";
import { MessageFeed } from "./MessageFeed.tsx";
import { PaneHeader } from "./PaneHeader.tsx";
import { ThreadHistoryDrawer } from "./ThreadHistoryDrawer.tsx";

function fileToBase64(file: File, errorMessage: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(errorMessage));
    reader.readAsDataURL(file);
  });
}

function makeInitialFallbackSnapshot(paneKind: PaneKind): ExtensionStateSnapshot {
  return {
    paneId: "boot",
    paneKind,
    locale: "en",
    connectionStatus: "connecting",
    serverOrigin: "http://127.0.0.1:3774",
    configuredServerOrigin: "",
    discoveredOrigin: null,
    hasStoredToken: false,
    environmentLabel: "AnyWork",
    errorMessage: null,
    workspaceRoot: null,
    workspaceName: null,
    projects: [],
    boundProjectId: null,
    threads: [],
    providers: [],
    serverSettings: null,
    managedPolicy: null,
    availableModels: [],
    selectedModel: null,
    modelFavorites: [],
    runtimeMode: "auto-accept-edits",
    interactionMode: "default",
    activeEditor: null,
    includeActiveSelectionDefault: true,
    skills: [],
    thread: {
      threadId: null,
      title: paneKind === "side_question" ? "Side Question" : "New Thread",
      projectId: null,
      isSideChat: paneKind === "side_question",
      parentThreadId: null,
      parentThreadTitle: null,
      sideChats: [],
      messages: [],
      trailingActivities: [],
      activePlan: null,
      liveActivity: null,
      tokenUsage: null,
      pendingApprovals: [],
      pendingQuestions: [],
      isRunning: false,
      modelSelection: null,
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
    },
  };
}

export function AnyWorkApp() {
  const [snapshot, setSnapshot] = useState<ExtensionStateSnapshot>(() =>
    makeInitialFallbackSnapshot(detectInitialPaneKind()),
  );
  const [text, setText] = useState("");
  const [includeSelection, setIncludeSelection] = useState(true);
  const [selectionOverridden, setSelectionOverridden] = useState(false);
  const [pinnedEditorContext, setPinnedEditorContext] = useState<EditorContextSnapshot | null>(
    null,
  );
  const [mentionPaths, setMentionPaths] = useState<ReadonlyArray<string>>([]);
  const [mentionResults, setMentionResults] = useState<ReadonlyArray<MentionCandidate>>([]);
  const [attachments, setAttachments] = useState<ReadonlyArray<PendingAttachmentItem>>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyAutoFocusSearch, setHistoryAutoFocusSearch] = useState(false);
  const [connectionSettingsOpen, setConnectionSettingsOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionRequestRef = useRef<string>("");
  const uploadCounterRef = useRef(0);
  const includeSelectionRef = useRef(includeSelection);
  const prevConnectionStatusRef = useRef(snapshot.connectionStatus);
  const localeRef = useRef(snapshot.locale);

  const effectiveIncludeSelection = selectionOverridden
    ? includeSelection
    : snapshot.includeActiveSelectionDefault;

  useEffect(() => {
    includeSelectionRef.current = effectiveIncludeSelection;
  }, [effectiveIncludeSelection]);

  const strings = getVscodeStrings(snapshot.locale);

  useEffect(() => {
    const unsubscribe = subscribeExtensionMessages((message) => {
      switch (message.type) {
        case "state": {
          const prevStatus = prevConnectionStatusRef.current;
          prevConnectionStatusRef.current = message.snapshot.connectionStatus;
          localeRef.current = message.snapshot.locale;
          setSnapshot(message.snapshot);
          persistWebviewPanelState({
            threadId: message.snapshot.thread.threadId,
            parentThreadId: message.snapshot.thread.parentThreadId,
          });
          // Auto-dismiss connection overlay only when transitioning into connected state,
          // not on routine state broadcasts while the user is editing connection settings.
          if (prevStatus !== "connected" && message.snapshot.connectionStatus === "connected") {
            setConnectionSettingsOpen(false);
          }
          break;
        }
        case "mentionResults": {
          if (message.requestId === mentionRequestRef.current) {
            setMentionResults(message.items);
          }
          break;
        }
        case "pickedFiles": {
          setMentionPaths((prev) => [
            ...new Set([...prev, ...message.items.map((item) => item.relativePath)]),
          ]);
          break;
        }
        case "attachmentUploaded": {
          const fallbackError = getVscodeStrings(localeRef.current).uploadFailed;
          setAttachments((prev) =>
            prev.map((item) =>
              item.requestId === message.requestId
                ? message.attachment
                  ? { ...item, status: "ready", attachment: message.attachment }
                  : { ...item, status: "error", error: message.error || fallbackError }
                : item,
            ),
          );
          break;
        }
        case "composerPrefill": {
          if (message.includeSelection !== undefined) {
            setSelectionOverridden(true);
            setIncludeSelection(message.includeSelection);
          }
          const resolution = resolveComposerPrefillAction({
            connectionStatus: prevConnectionStatusRef.current,
            ...(message.text !== undefined ? { text: message.text } : {}),
            ...(message.autoSend !== undefined ? { autoSend: message.autoSend } : {}),
            ...(message.editorContext ? { editorContext: message.editorContext } : {}),
          });
          if (resolution.shouldAutoSend && resolution.autoSendText !== undefined) {
            postToExtension({
              type: "sendMessage",
              text: resolution.autoSendText,
              includeActiveSelection: message.includeSelection ?? includeSelectionRef.current,
              mentionPaths: [],
              attachments: [],
              ...(resolution.pinnedEditorContext
                ? { editorContext: resolution.pinnedEditorContext }
                : {}),
            });
          } else {
            if (resolution.draftText !== undefined) {
              setText(resolution.draftText);
            }
            if (resolution.pinnedEditorContext) {
              setPinnedEditorContext(resolution.pinnedEditorContext);
            } else if (message.includeSelection === true) {
              setPinnedEditorContext(null);
            }
          }
          if (message.focus || (message.autoSend && !resolution.shouldAutoSend)) {
            requestAnimationFrame(() => textareaRef.current?.focus());
          }
          break;
        }
        case "toggleHistory": {
          setHistoryAutoFocusSearch(false);
          setHistoryOpen((prev) => (message.open !== undefined ? message.open : !prev));
          break;
        }
        case "toggleConnectionSettings": {
          setConnectionSettingsOpen((prev) => (message.open !== undefined ? message.open : !prev));
          break;
        }
      }
    });

    postToExtension({ type: "ready" });
    return unsubscribe;
  }, []);

  const handleSend = () => {
    const body = text.trim();
    const readyAttachments = attachments
      .filter((item) => item.status === "ready" && item.attachment)
      .map((item) => item.attachment!);
    if (!body && readyAttachments.length === 0) return;

    postToExtension({
      type: "sendMessage",
      text: body,
      includeActiveSelection: effectiveIncludeSelection,
      mentionPaths,
      attachments: readyAttachments,
      interactionMode: snapshot.interactionMode,
      ...(pinnedEditorContext ? { editorContext: pinnedEditorContext } : {}),
    });

    setText("");
    setMentionPaths([]);
    setAttachments([]);
    setPinnedEditorContext(null);
  };

  const handleUploadFile = (file: File) => {
    uploadCounterRef.current += 1;
    const requestId = `att-${uploadCounterRef.current}`;
    const isImage = file.type.startsWith("image/");
    setAttachments((prev) => [
      ...prev,
      {
        requestId,
        name: file.name || "attachment",
        type: isImage ? "image" : "file",
        status: "uploading",
      },
    ]);
    void fileToBase64(file, strings.failedToReadFile)
      .then((dataBase64) => {
        postToExtension({
          type: "uploadAttachment",
          requestId,
          name: file.name || "attachment",
          mimeType: file.type || "application/octet-stream",
          dataBase64,
          sizeBytes: file.size,
        });
      })
      .catch((error: unknown) => {
        setAttachments((prev) =>
          prev.map((item) =>
            item.requestId === requestId
              ? {
                  ...item,
                  status: "error",
                  error: error instanceof Error ? error.message : strings.failedToReadFile,
                }
              : item,
          ),
        );
      });
  };

  const handleRemoveAttachment = (requestId: string) => {
    const existing = attachments.find((item) => item.requestId === requestId);
    if (existing?.attachment) {
      postToExtension({ type: "deleteAttachment", attachmentId: existing.attachment.id });
    }
    setAttachments((prev) => prev.filter((item) => item.requestId !== requestId));
  };

  const handleSearchMentions = (query: string) => {
    const reqId = `mention-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    mentionRequestRef.current = reqId;
    postToExtension({ type: "searchMentions", query, requestId: reqId });
  };

  const handleBuiltinSlashAction = (actionId: string) => {
    switch (actionId) {
      case "side":
        postToExtension({ type: "openSideQuestion" });
        return;
      case "new":
        setPinnedEditorContext(null);
        postToExtension({ type: "newThread" });
        return;
      case "plan":
        postToExtension({
          type: "selectInteractionMode",
          mode: snapshot.interactionMode === "plan" ? "default" : "plan",
        });
        return;
      case "context":
        setSelectionOverridden(true);
        setIncludeSelection(true);
        if (snapshot.activeEditor) {
          setMentionPaths((prev) =>
            prev.includes(snapshot.activeEditor!.relativePath)
              ? prev
              : [...prev, snapshot.activeEditor!.relativePath],
          );
        }
        return;
      case "editor":
        postToExtension({ type: "openThreadInEditor" });
        return;
      case "clear":
        setText("");
        setMentionPaths([]);
        setPinnedEditorContext(null);
        return;
    }
  };

  const showConnectionOverlay =
    connectionSettingsOpen ||
    snapshot.connectionStatus === "auth_required" ||
    snapshot.connectionStatus === "error";

  const connectionOverlayClosable =
    snapshot.connectionStatus === "connected" || connectionSettingsOpen;

  const isBlockingConnectionOverlay = showConnectionOverlay && !connectionOverlayClosable;

  const isDisconnectedBanner =
    !showConnectionOverlay && snapshot.connectionStatus === "disconnected";

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      {!isBlockingConnectionOverlay && (
        <PaneHeader
          paneKind={snapshot.paneKind}
          connectionStatus={snapshot.connectionStatus}
          environmentLabel={snapshot.environmentLabel}
          thread={snapshot.thread}
          historyOpen={historyOpen}
          strings={strings}
          onToggleHistory={() => {
            setHistoryAutoFocusSearch(false);
            setHistoryOpen((prev) => !prev);
          }}
          onOpenSearch={() => {
            setHistoryAutoFocusSearch(true);
            setHistoryOpen(true);
          }}
          onNewThread={() => {
            setPinnedEditorContext(null);
            postToExtension({ type: "newThread" });
          }}
          onOpenSideQuestion={() => postToExtension({ type: "openSideQuestion" })}
          onSwitchSideChat={(threadId) => {
            setPinnedEditorContext(null);
            postToExtension({ type: "switchSideChat", threadId });
          }}
          onOpenParentThread={(threadId) => {
            setPinnedEditorContext(null);
            postToExtension({ type: "openThread", threadId });
          }}
          onOpenInEditor={() => postToExtension({ type: "openThreadInEditor" })}
          onMergeSideChat={(threadId) => postToExtension({ type: "mergeSideChat", threadId })}
          onRenameThread={(threadId) => postToExtension({ type: "renameThread", threadId })}
          onArchiveThread={(threadId) => postToExtension({ type: "archiveThread", threadId })}
          onDeleteThread={(threadId) => postToExtension({ type: "deleteThread", threadId })}
          onToggleConnection={() => setConnectionSettingsOpen((prev) => !prev)}
          onReconnect={() => postToExtension({ type: "reconnect" })}
        />
      )}

      {isDisconnectedBanner && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--warning-surface)] px-3 py-1.5 text-[11.5px]">
          <span className="truncate text-[var(--foreground)]">
            {snapshot.errorMessage || strings.disconnected}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConnectionSettingsOpen(true)}
              className="cursor-pointer rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium underline hover:opacity-80"
            >
              {strings.connectionSettings}
            </button>
            <button
              type="button"
              onClick={() => postToExtension({ type: "reconnect" })}
              className="cursor-pointer rounded-[5px] bg-[var(--primary)] px-2 py-0.5 text-[11px] font-medium text-[var(--primary-foreground)]"
            >
              {strings.reconnect}
            </button>
          </div>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {historyOpen && (
          <ThreadHistoryDrawer
            projects={snapshot.projects}
            boundProjectId={snapshot.boundProjectId}
            workspaceName={snapshot.workspaceName}
            threads={snapshot.threads}
            activeThreadId={snapshot.thread.threadId}
            autoFocusSearch={historyAutoFocusSearch}
            strings={strings}
            onSelectProject={(projectId) => postToExtension({ type: "selectProject", projectId })}
            onCreateWorkspaceProject={() => postToExtension({ type: "createWorkspaceProject" })}
            onSelectThread={(threadId) => {
              setPinnedEditorContext(null);
              postToExtension({ type: "openThread", threadId });
            }}
            onOpenThreadInEditor={(threadId) =>
              postToExtension({ type: "openThreadInEditor", threadId })
            }
            onNewThread={() => {
              setPinnedEditorContext(null);
              postToExtension({ type: "newThread" });
            }}
            onClose={() => setHistoryOpen(false)}
          />
        )}

        {showConnectionOverlay && (
          <ConnectionOverlay
            connectionStatus={snapshot.connectionStatus}
            configuredServerOrigin={snapshot.configuredServerOrigin}
            discoveredOrigin={snapshot.discoveredOrigin}
            hasStoredToken={snapshot.hasStoredToken}
            errorMessage={snapshot.errorMessage}
            closable={connectionOverlayClosable}
            strings={strings}
            onSaveConnection={(input) => {
              postToExtension({ type: "saveConnection", ...input });
              setConnectionSettingsOpen(false);
            }}
            onPairWithLocalCli={() => postToExtension({ type: "pairWithLocalCli" })}
            onClose={() => setConnectionSettingsOpen(false)}
          />
        )}

        <MessageFeed
          paneKind={snapshot.paneKind}
          workspaceRoot={snapshot.workspaceRoot}
          thread={snapshot.thread}
          strings={strings}
          onQuickPrompt={(prompt) => {
            postToExtension({
              type: "sendMessage",
              text: prompt,
              includeActiveSelection: effectiveIncludeSelection,
              mentionPaths: [],
              attachments: [],
              interactionMode: snapshot.interactionMode,
            });
          }}
          onApprovePlan={() => {
            postToExtension({ type: "selectInteractionMode", mode: "default" });
            postToExtension({
              type: "sendMessage",
              text: strings.approvePlanPrompt,
              includeActiveSelection: false,
              mentionPaths: [],
              attachments: [],
              interactionMode: "default",
            });
          }}
          onCopy={(copyText) => postToExtension({ type: "copyText", text: copyText })}
          onInsertCode={(code) => postToExtension({ type: "insertCode", code })}
          onOpenFile={(target) =>
            postToExtension({
              type: "openFile",
              filePath: target.filePath,
              ...(target.line !== undefined ? { line: target.line } : {}),
              ...(target.column !== undefined ? { column: target.column } : {}),
            })
          }
          onOpenExternal={(url) => postToExtension({ type: "openExternalUrl", url })}
          onLoadOutput={(itemId) => postToExtension({ type: "loadTurnItemOutput", itemId })}
          onForkSideQuestion={() => postToExtension({ type: "openSideQuestion" })}
        />

        <ApprovalPromptCard
          key={
            snapshot.thread.pendingQuestions[0]?.requestId ??
            snapshot.thread.pendingApprovals[0]?.requestId ??
            "none"
          }
          approval={snapshot.thread.pendingApprovals[0] ?? null}
          question={snapshot.thread.pendingQuestions[0] ?? null}
          strings={strings}
          onRespondApproval={(requestId, decision) =>
            postToExtension({ type: "respondApproval", requestId, decision })
          }
          onRespondUserInput={(requestId, answers) =>
            postToExtension({ type: "respondUserInput", requestId, answers })
          }
        />

        <Composer
          text={text}
          onTextChange={setText}
          includeSelection={effectiveIncludeSelection}
          onToggleIncludeSelection={() => {
            setSelectionOverridden(true);
            setIncludeSelection(!effectiveIncludeSelection);
          }}
          mentionPaths={mentionPaths}
          onAddMentionPath={(rel) =>
            setMentionPaths((prev) => (prev.includes(rel) ? prev : [...prev, rel]))
          }
          onRemoveMentionPath={(rel) =>
            setMentionPaths((prev) => prev.filter((item) => item !== rel))
          }
          attachments={attachments}
          onUploadFile={handleUploadFile}
          onRemoveAttachment={handleRemoveAttachment}
          activeEditor={pinnedEditorContext ?? snapshot.activeEditor}
          mentionResults={mentionResults}
          onSearchMentions={handleSearchMentions}
          onPickWorkspaceFile={() => postToExtension({ type: "pickWorkspaceFile" })}
          skills={snapshot.skills}
          providers={snapshot.providers}
          managedPolicy={snapshot.managedPolicy}
          availableModels={snapshot.availableModels}
          selectedModel={snapshot.selectedModel}
          modelFavorites={snapshot.modelFavorites}
          runtimeMode={snapshot.runtimeMode}
          interactionMode={snapshot.interactionMode}
          tokenUsage={snapshot.thread.tokenUsage}
          isRunning={snapshot.thread.isRunning}
          disabled={snapshot.connectionStatus !== "connected"}
          strings={strings}
          textareaRef={textareaRef}
          onSelectModel={(selection) => postToExtension({ type: "selectModel", selection })}
          onToggleFavorite={(instanceId, model) =>
            postToExtension({ type: "toggleFavoriteModel", instanceId, model })
          }
          onSelectRuntimeMode={(mode) => postToExtension({ type: "selectRuntimeMode", mode })}
          onSelectInteractionMode={(mode) =>
            postToExtension({ type: "selectInteractionMode", mode })
          }
          onRefreshModels={() => postToExtension({ type: "refreshModelCatalog" })}
          onBuiltinSlashAction={handleBuiltinSlashAction}
          onSend={() => handleSend()}
          onStop={() => postToExtension({ type: "stopRun" })}
        />
      </div>
    </div>
  );
}
