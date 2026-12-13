import * as NodeCrypto from "node:crypto";
import type { ThreadId } from "@t3tools/contracts";
import * as vscode from "vscode";

import type {
  EditorContextSnapshot,
  ExtensionStateSnapshot,
  ExtensionToWebviewMessage,
  PaneKind,
  VscodeLocale,
  WebviewToExtensionMessage,
} from "../shared/protocol.ts";
import type { AnyworkClient } from "./anyworkClient.ts";
import { mintLocalCliPairingToken } from "./authClient.ts";
import { resolveSaveConnectionUpdate, type CliPairingLocation } from "./serverDiscovery.ts";
import type { WorkspaceBridge } from "./workspaceBridge.ts";
import {
  deriveInitialThreadTitle,
  formatPromptWithEditorContext,
} from "./workspaceBridge.logic.ts";

export const SIDEBAR_VIEW_ID = "anywork.chatView";
export const EDITOR_PANEL_VIEW_TYPE = "anywork.chatPanel";
export const SIDE_QUESTION_PANEL_VIEW_TYPE = "anywork.sideQuestionPanel";

interface ManagedPane {
  readonly paneId: string;
  readonly paneKind: PaneKind;
  readonly webview: vscode.Webview;
  readonly panel?: vscode.WebviewPanel;
  readonly view?: vscode.WebviewView;
  threadId: ThreadId | null;
  parentThreadId: ThreadId | null;
  ready: boolean;
  pendingPrefill?:
    | Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>
    | undefined;
  pendingMessages: Array<ExtensionToWebviewMessage>;
}

export interface WebviewHostCallbacks {
  readonly saveConnectionSettings: (input: {
    readonly serverOrigin?: string;
    readonly credential?: string;
    readonly clearToken?: boolean;
  }) => Promise<void>;
  readonly getCliPairingLocation: () => CliPairingLocation | null;
  readonly getAutoCreateWorkspaceProject: () => boolean;
  readonly getIncludeActiveSelectionDefault: () => boolean;
  readonly getLocale: () => VscodeLocale;
  readonly persistSidebarThreadId: (threadId: ThreadId | null) => void;
  readonly loadSidebarThreadId: () => ThreadId | null;
}

export function buildWebviewHtml(input: {
  readonly webview: vscode.Webview;
  readonly extensionUri: vscode.Uri;
  readonly paneKind: PaneKind;
  readonly paneId: string;
}): string {
  const nonce = NodeCrypto.randomBytes(16).toString("base64");
  const scriptUri = input.webview.asWebviewUri(
    vscode.Uri.joinPath(input.extensionUri, "dist", "webview", "webview.js"),
  );
  const styleUri = input.webview.asWebviewUri(
    vscode.Uri.joinPath(input.extensionUri, "dist", "webview", "webview.css"),
  );
  const csp = [
    "default-src 'none'",
    `img-src ${input.webview.cspSource} data: blob:`,
    `font-src ${input.webview.cspSource} data:`,
    `style-src ${input.webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <link rel="stylesheet" href="${styleUri.toString()}" />
  <title>AnyWork</title>
</head>
<body data-pane-kind="${input.paneKind}" data-pane-id="${input.paneId}">
  <div id="root"></div>
  <script type="module" nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
}

function postToWebview(webview: vscode.Webview, message: ExtensionToWebviewMessage): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- VS Code Webview.postMessage accepts a single payload argument.
  void webview.postMessage(message);
}

export class WebviewHost implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly context: vscode.ExtensionContext;
  private readonly client: AnyworkClient;
  private readonly workspaceBridge: WorkspaceBridge;
  private readonly callbacks: WebviewHostCallbacks;
  private readonly panes = new Map<string, ManagedPane>();
  private sidebarPane: ManagedPane | null = null;
  private pendingSidebarPrefill:
    | Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>
    | undefined = undefined;
  private pendingSidebarResetThread = false;
  private pendingSidebarMessages: Array<ExtensionToWebviewMessage> = [];
  private lastFocusedPaneId: string | null = null;
  private paneCounter = 0;

  constructor(input: {
    readonly context: vscode.ExtensionContext;
    readonly client: AnyworkClient;
    readonly workspaceBridge: WorkspaceBridge;
    readonly callbacks: WebviewHostCallbacks;
  }) {
    this.context = input.context;
    this.client = input.client;
    this.workspaceBridge = input.workspaceBridge;
    this.callbacks = input.callbacks;
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    const paneId = "sidebar";
    const initialThreadId = this.pendingSidebarResetThread
      ? null
      : this.callbacks.loadSidebarThreadId();
    if (this.pendingSidebarResetThread) {
      this.pendingSidebarResetThread = false;
      this.callbacks.persistSidebarThreadId(null);
    }
    const pendingPrefill = this.pendingSidebarPrefill;
    this.pendingSidebarPrefill = undefined;
    const pendingMessages = this.pendingSidebarMessages;
    this.pendingSidebarMessages = [];

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview")],
    };
    webviewView.webview.html = buildWebviewHtml({
      webview: webviewView.webview,
      extensionUri: this.context.extensionUri,
      paneKind: "sidebar",
      paneId,
    });

    const pane: ManagedPane = {
      paneId,
      paneKind: "sidebar",
      webview: webviewView.webview,
      view: webviewView,
      threadId: initialThreadId,
      parentThreadId: null,
      ready: false,
      ...(pendingPrefill ? { pendingPrefill } : {}),
      pendingMessages,
    };
    this.sidebarPane = pane;
    this.panes.set(paneId, pane);
    this.lastFocusedPaneId = paneId;
    this.client.bindPaneThread(paneId, initialThreadId);

    webviewView.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(pane, raw as WebviewToExtensionMessage);
    });
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.lastFocusedPaneId = paneId;
        this.pushStateToPane(pane);
      }
    });
    webviewView.onDidDispose(() => {
      this.panes.delete(paneId);
      if (this.sidebarPane === pane) {
        this.sidebarPane = null;
      }
      this.client.unbindPane(paneId);
    });
  }

  openEditorPanel(options: {
    readonly threadId: ThreadId | null;
    readonly paneKind?: "editor" | "side_question";
    readonly parentThreadId?: ThreadId | null;
    readonly title?: string;
    readonly viewColumn?: vscode.ViewColumn;
    readonly prefill?: Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>;
  }): void {
    const paneKind = options.paneKind ?? "editor";
    // Reuse an existing panel already showing the exact same thread.
    if (options.threadId) {
      for (const existing of this.panes.values()) {
        if (existing.panel && existing.threadId === options.threadId) {
          existing.panel.reveal(options.viewColumn ?? existing.panel.viewColumn);
          if (options.prefill) {
            this.deliverPrefill(existing, options.prefill);
          }
          return;
        }
      }
    }

    this.paneCounter += 1;
    const paneId = `${paneKind}-${this.paneCounter}`;
    const viewType =
      paneKind === "side_question" ? SIDE_QUESTION_PANEL_VIEW_TYPE : EDITOR_PANEL_VIEW_TYPE;
    const defaultTitle =
      options.title || (paneKind === "side_question" ? "Side Question" : "AnyWork");

    const panel = vscode.window.createWebviewPanel(
      viewType,
      defaultTitle,
      options.viewColumn ??
        (paneKind === "side_question" ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active),
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        enableFindWidget: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview")],
      },
    );

    this.attachPanel(panel, {
      paneId,
      paneKind,
      threadId: options.threadId,
      parentThreadId: options.parentThreadId ?? null,
      ...(options.prefill ? { prefill: options.prefill } : {}),
    });
  }

  deserializePanel(
    panel: vscode.WebviewPanel,
    paneKind: "editor" | "side_question",
    state: unknown,
  ): void {
    const parsed =
      typeof state === "object" && state !== null
        ? (state as { readonly threadId?: unknown; readonly parentThreadId?: unknown })
        : {};
    const threadId =
      typeof parsed.threadId === "string" && parsed.threadId.length > 0
        ? (parsed.threadId as ThreadId)
        : null;
    const parentThreadId =
      typeof parsed.parentThreadId === "string" && parsed.parentThreadId.length > 0
        ? (parsed.parentThreadId as ThreadId)
        : null;

    this.paneCounter += 1;
    this.attachPanel(panel, {
      paneId: `${paneKind}-${this.paneCounter}`,
      paneKind,
      threadId,
      parentThreadId,
    });
  }

  getActiveThreadId(): ThreadId | null {
    const focused = this.lastFocusedPaneId ? this.panes.get(this.lastFocusedPaneId) : undefined;
    return focused?.threadId ?? this.sidebarPane?.threadId ?? null;
  }

  focusSidebar(
    prefill?: Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>,
  ): void {
    if (this.sidebarPane) {
      this.sidebarPane.view?.show(false);
      if (prefill) {
        this.deliverPrefill(this.sidebarPane, prefill);
      }
    } else if (prefill) {
      this.pendingSidebarPrefill = prefill;
    }
    void vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`);
  }

  startNewThreadInActivePane(): void {
    const target = this.getPreferredPane();
    if (!target) {
      this.pendingSidebarResetThread = true;
      this.focusSidebar({ type: "composerPrefill", focus: true });
      return;
    }
    this.setPaneThread(target, null);
    this.deliverPrefill(target, { type: "composerPrefill", focus: true });
  }

  toggleHistoryInActivePane(): void {
    const target = this.getPreferredPane();
    if (!target) {
      this.pendingSidebarMessages.push({ type: "toggleHistory" });
      this.focusSidebar();
      return;
    }
    this.deliverMessage(target, { type: "toggleHistory" });
  }

  toggleConnectionSettingsInActivePane(open?: boolean): void {
    const message: ExtensionToWebviewMessage = {
      type: "toggleConnectionSettings",
      ...(open !== undefined ? { open } : {}),
    };
    const target = this.getPreferredPane();
    if (!target) {
      this.pendingSidebarMessages.push(message);
      this.focusSidebar();
      return;
    }
    this.deliverMessage(target, message);
  }

  async openSideQuestion(options?: {
    readonly sourceThreadId?: ThreadId | null;
    readonly sourcePaneId?: string;
    readonly initialPrompt?: string;
    readonly title?: string;
    readonly includeSelection?: boolean;
    readonly autoSend?: boolean;
    readonly editorContext?: EditorContextSnapshot;
  }): Promise<void> {
    const invokingPane = options?.sourcePaneId
      ? this.panes.get(options.sourcePaneId)
      : this.getPreferredPane();
    const rawSourceId =
      options?.sourceThreadId !== undefined
        ? options.sourceThreadId
        : (invokingPane?.threadId ?? this.getActiveThreadId());
    const invokingIsSideSource =
      invokingPane?.paneKind === "side_question" &&
      (options?.sourceThreadId === undefined || options.sourceThreadId === invokingPane.threadId);
    const resolvedParentId = this.resolveSideChatForkParent(
      rawSourceId,
      invokingPane?.parentThreadId ?? null,
      invokingIsSideSource,
    );

    const prefill: Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }> = {
      type: "composerPrefill",
      ...(options?.initialPrompt ? { text: options.initialPrompt } : {}),
      focus: true,
      ...(options?.includeSelection !== undefined
        ? { includeSelection: options.includeSelection }
        : {}),
      ...(options?.autoSend !== undefined ? { autoSend: options.autoSend } : {}),
      ...(options?.editorContext ? { editorContext: options.editorContext } : {}),
    };

    let nextThreadId: ThreadId | null = null;
    if (resolvedParentId && this.client.hasThread(resolvedParentId)) {
      try {
        nextThreadId = await this.client.forkSideChat({
          sourceThreadId: resolvedParentId,
          ...(options?.title ? { title: options.title } : {}),
        });
      } catch (error) {
        void vscode.window.showWarningMessage(
          `Forking side chat failed, opening standalone side panel: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const reusablePane = this.findReusableSideQuestionPane(
      options?.sourcePaneId ?? (invokingIsSideSource ? invokingPane?.paneId : undefined),
      resolvedParentId,
    );
    if (reusablePane) {
      reusablePane.parentThreadId = resolvedParentId;
      this.setPaneThread(reusablePane, nextThreadId);
      reusablePane.panel?.reveal(reusablePane.panel.viewColumn);
      this.deliverPrefill(reusablePane, prefill);
      return;
    }

    this.openEditorPanel({
      threadId: nextThreadId,
      paneKind: "side_question",
      parentThreadId: resolvedParentId,
      title: options?.title ? `Side Question: ${options.title}` : "Side Question",
      viewColumn: vscode.ViewColumn.Beside,
      prefill,
    });
  }

  private resolveSideChatForkParent(
    rawSourceId: ThreadId | null,
    fallbackParentId: ThreadId | null,
    sourceIsSidePane: boolean,
  ): ThreadId | null {
    if (
      sourceIsSidePane &&
      fallbackParentId &&
      (!rawSourceId || rawSourceId !== fallbackParentId)
    ) {
      return this.resolveSideChatForkParent(fallbackParentId, null, false);
    }
    let candidate: ThreadId | null = rawSourceId ?? fallbackParentId;
    const visited = new Set<ThreadId>();
    while (candidate && !visited.has(candidate)) {
      visited.add(candidate);
      const summary = this.client.getThreadSummary(candidate);
      const viewState = this.client.getThreadViewState(candidate);
      const isSide = summary?.isSideChat ?? viewState.isSideChat;
      if (!isSide) {
        return candidate;
      }
      candidate =
        summary?.parentThreadId ??
        viewState.parentThreadId ??
        (fallbackParentId && fallbackParentId !== candidate ? fallbackParentId : null);
    }
    return null;
  }

  private findReusableSideQuestionPane(
    sourcePaneId: string | undefined,
    parentThreadId: ThreadId | null,
  ): ManagedPane | null {
    if (sourcePaneId) {
      const sourcePane = this.panes.get(sourcePaneId);
      if (sourcePane?.paneKind === "side_question" && sourcePane.panel) {
        return sourcePane;
      }
    }
    if (parentThreadId) {
      for (const existing of this.panes.values()) {
        if (existing.paneKind !== "side_question" || !existing.panel) continue;
        const effectiveParentId =
          existing.parentThreadId ??
          (existing.threadId
            ? (this.client.getThreadSummary(existing.threadId)?.parentThreadId ?? null)
            : null);
        if (effectiveParentId === parentThreadId) {
          return existing;
        }
      }
    }
    return null;
  }

  broadcastState(): void {
    for (const pane of this.panes.values()) {
      this.syncPanelTitle(pane);
      if (pane.ready) {
        this.pushStateToPane(pane);
      }
    }
  }

  handleThreadRemoved(threadId: ThreadId): void {
    const affected = [...this.panes.values()].filter((pane) => pane.threadId === threadId);
    for (const pane of affected) {
      if (pane.paneKind === "side_question" && pane.panel) {
        pane.threadId = null;
        pane.panel.dispose();
      } else {
        this.setPaneThread(pane, null);
      }
    }
  }

  dispose(): void {
    for (const pane of this.panes.values()) {
      pane.panel?.dispose();
      this.client.unbindPane(pane.paneId);
    }
    this.panes.clear();
    this.sidebarPane = null;
  }

  private attachPanel(
    panel: vscode.WebviewPanel,
    config: {
      readonly paneId: string;
      readonly paneKind: "editor" | "side_question";
      readonly threadId: ThreadId | null;
      readonly parentThreadId: ThreadId | null;
      readonly prefill?: Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>;
    },
  ): void {
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "icon.png");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview")],
    };
    panel.webview.html = buildWebviewHtml({
      webview: panel.webview,
      extensionUri: this.context.extensionUri,
      paneKind: config.paneKind,
      paneId: config.paneId,
    });

    const pane: ManagedPane = {
      paneId: config.paneId,
      paneKind: config.paneKind,
      webview: panel.webview,
      panel,
      threadId: config.threadId,
      parentThreadId: config.parentThreadId,
      ready: false,
      ...(config.prefill ? { pendingPrefill: config.prefill } : {}),
      pendingMessages: [],
    };
    this.panes.set(config.paneId, pane);
    this.lastFocusedPaneId = config.paneId;
    this.client.bindPaneThread(config.paneId, config.threadId);

    panel.webview.onDidReceiveMessage((raw) => {
      void this.handleMessage(pane, raw as WebviewToExtensionMessage);
    });
    panel.onDidChangeViewState((event) => {
      if (event.webviewPanel.active) {
        this.lastFocusedPaneId = config.paneId;
        this.pushStateToPane(pane);
      }
    });
    panel.onDidDispose(() => {
      this.panes.delete(config.paneId);
      if (this.lastFocusedPaneId === config.paneId) {
        this.lastFocusedPaneId = this.sidebarPane?.paneId ?? null;
      }
      this.client.unbindPane(config.paneId);
    });
  }

  private getPreferredPane(): ManagedPane | null {
    if (this.lastFocusedPaneId) {
      const focused = this.panes.get(this.lastFocusedPaneId);
      if (focused) return focused;
    }
    return this.sidebarPane ?? [...this.panes.values()][0] ?? null;
  }

  private setPaneThread(pane: ManagedPane, threadId: ThreadId | null): void {
    pane.threadId = threadId;
    if (pane.paneKind === "sidebar") {
      this.callbacks.persistSidebarThreadId(threadId);
    }
    this.client.bindPaneThread(pane.paneId, threadId);
    this.syncPanelTitle(pane);
    this.pushStateToPane(pane);
  }

  private syncPanelTitle(pane: ManagedPane): void {
    if (!pane.panel) return;
    const threadState = this.client.getThreadViewState(pane.threadId, {
      isSideChat: pane.paneKind === "side_question",
      parentThreadId: pane.parentThreadId,
    });
    if (pane.paneKind === "side_question" || threadState.isSideChat) {
      const label =
        threadState.title && threadState.title !== "Side Question"
          ? `Side Question: ${threadState.title}`
          : "Side Question";
      pane.panel.title = label.slice(0, 48);
    } else {
      pane.panel.title = (threadState.title || "AnyWork").slice(0, 48);
    }
  }

  private deliverPrefill(
    pane: ManagedPane,
    prefill: Extract<ExtensionToWebviewMessage, { readonly type: "composerPrefill" }>,
  ): void {
    if (!pane.ready) {
      pane.pendingPrefill = prefill;
      return;
    }
    postToWebview(pane.webview, prefill);
  }

  private deliverMessage(pane: ManagedPane, message: ExtensionToWebviewMessage): void {
    if (!pane.ready) {
      pane.pendingMessages.push(message);
      return;
    }
    postToWebview(pane.webview, message);
  }

  private pushStateToPane(pane: ManagedPane): void {
    const shared = this.client.getSharedSnapshot();
    const workspaceFolder = this.workspaceBridge.getPrimaryWorkspaceFolder();
    const thread = this.client.getThreadViewState(pane.threadId, {
      isSideChat: pane.paneKind === "side_question",
      parentThreadId: pane.parentThreadId,
    });
    const snapshot: ExtensionStateSnapshot = {
      paneId: pane.paneId,
      paneKind: pane.paneKind,
      locale: this.callbacks.getLocale(),
      connectionStatus: shared.connectionStatus,
      serverOrigin: shared.serverOrigin,
      configuredServerOrigin: shared.configuredServerOrigin,
      discoveredOrigin: shared.discoveredOrigin,
      hasStoredToken: shared.hasStoredToken,
      environmentLabel: shared.environmentLabel,
      errorMessage: shared.errorMessage,
      workspaceRoot: workspaceFolder?.root ?? null,
      workspaceName: workspaceFolder?.name ?? null,
      projects: shared.projects,
      boundProjectId: shared.boundProjectId,
      threads: shared.threads,
      providers: shared.providers,
      serverSettings: shared.serverSettings,
      managedPolicy: shared.managedPolicy,
      availableModels: shared.availableModels,
      selectedModel: thread.modelSelection ?? shared.selectedModel,
      modelFavorites: shared.modelFavorites,
      runtimeMode: thread.threadId ? thread.runtimeMode : shared.runtimeMode,
      interactionMode: thread.threadId ? thread.interactionMode : shared.interactionMode,
      activeEditor: this.workspaceBridge.getActiveEditorSnapshot(),
      includeActiveSelectionDefault: this.callbacks.getIncludeActiveSelectionDefault(),
      thread,
      skills: shared.skills,
    };

    postToWebview(pane.webview, {
      type: "state",
      snapshot,
    });
  }

  private async handleMessage(pane: ManagedPane, msg: WebviewToExtensionMessage): Promise<void> {
    try {
      switch (msg.type) {
        case "ready": {
          pane.ready = true;
          this.pushStateToPane(pane);
          if (pane.pendingPrefill) {
            const pending = pane.pendingPrefill;
            pane.pendingPrefill = undefined;
            postToWebview(pane.webview, pending);
          }
          if (pane.pendingMessages.length > 0) {
            const queued = pane.pendingMessages.splice(0, pane.pendingMessages.length);
            for (const queuedMessage of queued) {
              postToWebview(pane.webview, queuedMessage);
            }
          }
          return;
        }
        case "sendMessage": {
          const workspace = this.workspaceBridge.getPrimaryWorkspaceFolder();
          const activeEditor = msg.editorContext ?? this.workspaceBridge.getActiveEditorSnapshot();
          const formattedText = formatPromptWithEditorContext({
            text: msg.text,
            activeEditor,
            includeActiveSelection: msg.includeActiveSelection,
            mentionPaths: msg.mentionPaths,
          });
          const defaultTitle = deriveInitialThreadTitle({
            rawText: msg.text,
            composedText: formattedText,
            ...(activeEditor?.fileName ? { fallback: activeEditor.fileName } : {}),
          });
          const result = await this.client.sendMessage({
            threadId: pane.threadId,
            text: formattedText,
            defaultTitle,
            attachments: msg.attachments,
            ...(msg.interactionMode ? { interactionMode: msg.interactionMode } : {}),
            ...(this.callbacks.getAutoCreateWorkspaceProject() && workspace
              ? {
                  autoCreateWorkspaceRoot: workspace.root,
                  autoCreateWorkspaceName: workspace.name,
                }
              : {}),
          });
          if (pane.threadId !== result.threadId) {
            this.setPaneThread(pane, result.threadId);
          }
          return;
        }
        case "stopRun": {
          if (pane.threadId) {
            await this.client.stopRun(pane.threadId);
          }
          return;
        }
        case "newThread": {
          this.setPaneThread(pane, null);
          return;
        }
        case "openThread": {
          this.setPaneThread(pane, msg.threadId);
          return;
        }
        case "openThreadInEditor": {
          const targetId = msg.threadId ?? pane.threadId;
          this.openEditorPanel({
            threadId: targetId,
            paneKind: "editor",
            viewColumn: vscode.ViewColumn.Active,
          });
          return;
        }
        case "openSideQuestion": {
          await this.openSideQuestion({
            sourceThreadId: msg.sourceThreadId ?? pane.threadId,
            sourcePaneId: pane.paneId,
            ...(msg.initialPrompt ? { initialPrompt: msg.initialPrompt } : {}),
            ...(msg.title ? { title: msg.title } : {}),
          });
          return;
        }
        case "switchSideChat": {
          this.setPaneThread(pane, msg.threadId);
          return;
        }
        case "mergeSideChat": {
          const merged = await this.client.mergeSideChat(msg.threadId);
          if (merged) {
            void vscode.window.showInformationMessage(
              "Merged side question back into parent thread.",
            );
          } else {
            void vscode.window.showWarningMessage(
              "Complete at least one turn in the side question before merging back.",
            );
          }
          return;
        }
        case "renameThread": {
          let nextTitle = msg.title?.trim();
          if (!nextTitle) {
            const currentTitle = this.client.getThreadViewState(msg.threadId).title;
            const prompted = await vscode.window.showInputBox({
              title: "Rename Thread",
              prompt: "Enter a new title for this thread",
              value: currentTitle,
            });
            if (!prompted?.trim()) return;
            nextTitle = prompted.trim();
          }
          await this.client.renameThread(msg.threadId, nextTitle);
          return;
        }
        case "archiveThread": {
          await this.client.archiveThread(msg.threadId);
          this.handleThreadRemoved(msg.threadId);
          return;
        }
        case "deleteThread": {
          const confirmed = await vscode.window.showWarningMessage(
            "Delete this thread permanently?",
            {
              modal: true,
              detail: "This removes the thread history from your AnyWork server.",
            },
            "Delete",
          );
          if (confirmed !== "Delete") {
            return;
          }
          await this.client.deleteThread(msg.threadId);
          this.handleThreadRemoved(msg.threadId);
          return;
        }
        case "selectProject": {
          this.client.selectProject(msg.projectId);
          return;
        }
        case "createWorkspaceProject": {
          const workspace = this.workspaceBridge.getPrimaryWorkspaceFolder();
          if (!workspace) {
            void vscode.window.showWarningMessage("Open a workspace folder in VS Code first.");
            return;
          }
          await this.client.createProjectForWorkspace(workspace.root, workspace.name);
          return;
        }
        case "selectModel": {
          this.client.selectModel(pane.threadId, msg.selection);
          return;
        }
        case "toggleFavoriteModel": {
          await this.client.toggleFavoriteModel(msg.instanceId, msg.model);
          return;
        }
        case "selectRuntimeMode": {
          this.client.selectRuntimeMode(pane.threadId, msg.mode);
          return;
        }
        case "selectInteractionMode": {
          this.client.selectInteractionMode(pane.threadId, msg.mode);
          return;
        }
        case "refreshModelCatalog": {
          this.client.refreshModelCatalog();
          return;
        }
        case "respondApproval": {
          if (pane.threadId) {
            await this.client.respondApproval({
              threadId: pane.threadId,
              requestId: msg.requestId,
              decision: msg.decision,
              ...(msg.feedback ? { feedback: msg.feedback } : {}),
            });
          }
          return;
        }
        case "respondUserInput": {
          if (pane.threadId) {
            await this.client.respondUserInput({
              threadId: pane.threadId,
              requestId: msg.requestId,
              answers: msg.answers,
            });
          }
          return;
        }
        case "loadTurnItemOutput": {
          if (pane.threadId) {
            await this.client.loadTurnItemOutput(pane.threadId, msg.itemId);
          }
          return;
        }
        case "searchMentions": {
          const items = await this.workspaceBridge.searchMentions(msg.query);
          postToWebview(pane.webview, {
            type: "mentionResults",
            requestId: msg.requestId,
            items,
          });
          return;
        }
        case "pickWorkspaceFile": {
          const items = await this.workspaceBridge.pickWorkspaceFiles();
          if (items.length > 0) {
            postToWebview(pane.webview, {
              type: "pickedFiles",
              items,
            });
          }
          return;
        }
        case "uploadAttachment": {
          try {
            const bytes = Buffer.from(msg.dataBase64, "base64");
            const attachment = await this.client.uploadAttachment({
              name: msg.name,
              mimeType: msg.mimeType,
              bytes,
            });
            postToWebview(pane.webview, {
              type: "attachmentUploaded",
              requestId: msg.requestId,
              attachment,
            });
          } catch (error) {
            postToWebview(pane.webview, {
              type: "attachmentUploaded",
              requestId: msg.requestId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return;
        }
        case "deleteAttachment": {
          await this.client.deleteAttachment(msg.attachmentId);
          return;
        }
        case "openFile": {
          await this.workspaceBridge.openFileLocation(msg.filePath, msg.line, msg.column);
          return;
        }
        case "insertCode": {
          await this.workspaceBridge.insertCodeAtCursor(msg.code);
          return;
        }
        case "copyText": {
          await vscode.env.clipboard.writeText(msg.text);
          return;
        }
        case "saveConnection": {
          const shared = this.client.getSharedSnapshot();
          const update = resolveSaveConnectionUpdate({
            ...(msg.serverOrigin !== undefined ? { serverOrigin: msg.serverOrigin } : {}),
            ...(msg.credential !== undefined ? { credential: msg.credential } : {}),
            ...(msg.clearToken ? { clearToken: true } : {}),
            configuredServerOrigin: shared.configuredServerOrigin,
            discoveredOrigin: shared.discoveredOrigin,
          });
          await this.callbacks.saveConnectionSettings(update);
          return;
        }
        case "pairWithLocalCli": {
          const workspace = this.workspaceBridge.getPrimaryWorkspaceFolder();
          const location = this.callbacks.getCliPairingLocation();
          const result = await mintLocalCliPairingToken({
            workspaceRoot: workspace?.root ?? null,
            ...(location
              ? {
                  baseDir: location.baseDir,
                  isDevState: location.isDevState,
                  ...(location.devUrl ? { devUrl: location.devUrl } : {}),
                }
              : {}),
          });
          if (!result.ok) {
            void vscode.window.showErrorMessage(`Local CLI pairing failed: ${result.message}`);
            return;
          }
          // Keep auto-discovery intact by saving only the credential (do not pin an ephemeral local port).
          await this.callbacks.saveConnectionSettings({
            credential: result.credential,
          });
          return;
        }
        case "reconnect": {
          this.client.reconnect();
          return;
        }
        case "openExternalUrl": {
          try {
            const parsed = new URL(msg.url);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              await vscode.env.openExternal(vscode.Uri.parse(parsed.toString()));
            }
          } catch {
            // Ignore malformed URLs.
          }
          return;
        }
      }
    } catch (error) {
      void vscode.window.showErrorMessage(
        `AnyWork: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
