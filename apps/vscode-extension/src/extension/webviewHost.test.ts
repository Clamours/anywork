import type { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type {
  EditorContextSnapshot,
  ExtensionToWebviewMessage,
  ThreadListItem,
  ThreadViewState,
} from "../shared/protocol.ts";
import type { AnyworkClient } from "./anyworkClient.ts";
import { createEmptyThreadViewState } from "./threadProjection.logic.ts";
import type { WorkspaceBridge } from "./workspaceBridge.ts";

interface MockPanelHandle {
  readonly viewType: string;
  title: string;
  readonly active: boolean;
  readonly visible: boolean;
  readonly viewColumn: number;
  readonly reveal: ReturnType<typeof vi.fn>;
  readonly dispose: () => void;
  readonly _triggerMessage: (msg: unknown) => void;
  readonly _posted: Array<ExtensionToWebviewMessage>;
  readonly _isDisposed: () => boolean;
}

interface MockVscodeHarness {
  executedCommands: Array<{ readonly command: string; readonly args: ReadonlyArray<unknown> }>;
  warningConfirmResult: string | undefined;
  inputBoxResult: string | undefined;
  inputBoxCalls: Array<unknown>;
  warningCalls: Array<{ readonly message: string; readonly options: unknown }>;
  openedExternalUrls: Array<string>;
  createdPanels: Array<MockPanelHandle>;
}

const mockHarness: MockVscodeHarness = {
  executedCommands: [],
  warningConfirmResult: undefined,
  inputBoxResult: undefined,
  inputBoxCalls: [],
  warningCalls: [],
  openedExternalUrls: [],
  createdPanels: [],
};

function resetMockHarness(
  overrides?: Partial<Pick<MockVscodeHarness, "warningConfirmResult" | "inputBoxResult">>,
) {
  mockHarness.executedCommands = [];
  mockHarness.warningCalls = [];
  mockHarness.inputBoxCalls = [];
  mockHarness.openedExternalUrls = [];
  mockHarness.createdPanels = [];
  mockHarness.warningConfirmResult = overrides?.warningConfirmResult;
  mockHarness.inputBoxResult = overrides?.inputBoxResult;
}

vi.mock("vscode", () => ({
  Uri: {
    file: (p: string) => ({ fsPath: p, path: p, toString: () => `file://${p}` }),
    parse: (v: string) => ({ fsPath: v, path: v, toString: () => v }),
    joinPath: (base: { readonly path: string }, ...segs: ReadonlyArray<string>) => {
      const joined = [base.path, ...segs].join("/").replace(/\/+/g, "/");
      return { fsPath: joined, path: joined, toString: () => `file://${joined}` };
    },
  },
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
  commands: {
    executeCommand: (command: string, ...args: ReadonlyArray<unknown>) => {
      mockHarness.executedCommands.push({ command, args });
      return Promise.resolve(undefined);
    },
  },
  window: {
    showWarningMessage: (message: string, options?: unknown) => {
      mockHarness.warningCalls.push({ message, options });
      return Promise.resolve(mockHarness.warningConfirmResult);
    },
    showErrorMessage: () => Promise.resolve(undefined),
    showInformationMessage: () => Promise.resolve(undefined),
    showInputBox: (options?: unknown) => {
      mockHarness.inputBoxCalls.push(options);
      return Promise.resolve(mockHarness.inputBoxResult);
    },
    createWebviewPanel: (viewType: string, title: string) => {
      let messageHandler: ((msg: unknown) => void) | null = null;
      const disposeHandlers: Array<() => void> = [];
      const posted: Array<ExtensionToWebviewMessage> = [];
      let disposed = false;
      const panelHandle = {
        viewType,
        title,
        active: true,
        visible: true,
        viewColumn: -2,
        webview: {
          options: {},
          html: "",
          cspSource: "https://webview.vscode-cdn.net",
          asWebviewUri: (uri: { readonly path: string }) => ({
            toString: () => `vscode-resource:${uri.path}`,
          }),
          postMessage: (msg: ExtensionToWebviewMessage) => {
            posted.push(msg);
            return Promise.resolve(true);
          },
          onDidReceiveMessage: (fn: (msg: unknown) => void) => {
            messageHandler = fn;
            return { dispose: () => undefined };
          },
        },
        onDidChangeViewState: () => ({ dispose: () => undefined }),
        onDidDispose: (fn: () => void) => {
          disposeHandlers.push(fn);
          return { dispose: () => undefined };
        },
        reveal: vi.fn(),
        dispose: () => {
          if (disposed) return;
          disposed = true;
          for (const handler of disposeHandlers) {
            handler();
          }
        },
        _triggerMessage: (msg: unknown) => messageHandler?.(msg),
        _posted: posted,
        _isDisposed: () => disposed,
      };
      mockHarness.createdPanels.push(panelHandle);
      return panelHandle;
    },
  },
  env: {
    clipboard: {
      writeText: () => Promise.resolve(),
      readText: () => Promise.resolve(""),
    },
    openExternal: (uri: { readonly toString: () => string }) => {
      mockHarness.openedExternalUrls.push(uri.toString());
      return Promise.resolve(true);
    },
  },
}));

import { buildWebviewHtml, WebviewHost } from "./webviewHost.ts";

function createFakeClient(overrides?: {
  readonly deleteThread?: (id: ThreadId) => Promise<void>;
  readonly renameThread?: (id: ThreadId, title: string) => Promise<void>;
  readonly sendMessage?: (input: {
    readonly threadId: ThreadId | null;
    readonly text: string;
    readonly defaultTitle?: string;
  }) => Promise<{ readonly threadId: ThreadId }>;
  readonly forkSideChat?: (input: {
    readonly sourceThreadId: ThreadId;
    readonly title?: string;
  }) => Promise<ThreadId>;
  readonly threads?: ReadonlyArray<ThreadListItem>;
  readonly configuredServerOrigin?: string;
  readonly discoveredOrigin?: string | null;
}) {
  const threadMap = new Map<ThreadId, ThreadListItem>(
    (overrides?.threads ?? []).map((t) => [t.id, t]),
  );

  const emptyThread = (
    threadId: ThreadId | null,
    meta?: { readonly isSideChat?: boolean; readonly parentThreadId?: ThreadId | null },
  ): ThreadViewState => {
    const summary = threadId ? threadMap.get(threadId) : undefined;
    const isSideChat = summary?.isSideChat ?? meta?.isSideChat ?? false;
    const parentThreadId = summary?.parentThreadId ?? meta?.parentThreadId ?? null;
    return {
      ...createEmptyThreadViewState({
        projectId: null,
        modelSelection: null,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        isSideChat,
        parentThreadId,
      }),
      threadId,
      title: summary?.title ?? (threadId ? "Test thread" : "New thread"),
    };
  };

  const client = {
    bindPaneThread: vi.fn(),
    unbindPane: vi.fn(),
    hasThread: (threadId: ThreadId) => threadMap.has(threadId),
    getThreadSummary: (threadId: ThreadId) => threadMap.get(threadId) ?? null,
    getSharedSnapshot: () => ({
      connectionStatus: "connected" as const,
      serverOrigin: overrides?.discoveredOrigin ?? "http://127.0.0.1:3774",
      configuredServerOrigin: overrides?.configuredServerOrigin ?? "",
      discoveredOrigin: overrides?.discoveredOrigin ?? null,
      hasStoredToken: false,
      environmentLabel: "Local",
      errorMessage: null,
      projects: [],
      boundProjectId: null,
      threads: [...threadMap.values()],
      providers: [],
      serverSettings: null,
      managedPolicy: null,
      availableModels: [],
      selectedModel: null,
      modelFavorites: [],
      runtimeMode: "auto-accept-edits" as const,
      interactionMode: "default" as const,
      skills: [],
    }),
    getThreadViewState: (
      threadId: ThreadId | null,
      meta?: { readonly isSideChat?: boolean; readonly parentThreadId?: ThreadId | null },
    ) => emptyThread(threadId, meta),
    deleteThread: overrides?.deleteThread ?? vi.fn(async () => undefined),
    renameThread: overrides?.renameThread ?? vi.fn(async () => undefined),
    sendMessage:
      overrides?.sendMessage ??
      vi.fn(async (input: { readonly threadId: ThreadId | null }) => ({
        threadId: input.threadId ?? ("thread-new" as ThreadId),
      })),
    forkSideChat:
      overrides?.forkSideChat ??
      vi.fn(async () => {
        const nextId = `side-fork-${threadMap.size + 1}` as ThreadId;
        return nextId;
      }),
  };

  return client as unknown as AnyworkClient & {
    readonly deleteThread: ReturnType<typeof vi.fn>;
    readonly renameThread: ReturnType<typeof vi.fn>;
    readonly sendMessage: ReturnType<typeof vi.fn>;
    readonly forkSideChat: ReturnType<typeof vi.fn>;
  };
}

function makeThreadSummary(input: {
  readonly id: ThreadId;
  readonly title?: string;
  readonly isSideChat?: boolean;
  readonly parentThreadId?: ThreadId | null;
}): ThreadListItem {
  return {
    id: input.id,
    projectId: "proj-1" as ProjectId,
    title: input.title ?? "Thread",
    status: "idle",
    updatedAt: "2026-12-12T06:00:00.000Z",
    isSideChat: input.isSideChat ?? false,
    parentThreadId: input.parentThreadId ?? null,
    hasPendingRequest: false,
    providerInstanceId: "devReplay" as ProviderInstanceId,
    model: "showcase",
  };
}

function createFakeWorkspaceBridge(): WorkspaceBridge {
  return {
    getPrimaryWorkspaceFolder: () => ({ root: "/workspace/repo", name: "repo" }),
    getActiveEditorSnapshot: () => null,
  } as unknown as WorkspaceBridge;
}

function createFakeSidebarView() {
  let messageHandler: ((msg: unknown) => void) | null = null;
  const posted: Array<ExtensionToWebviewMessage> = [];
  const webview = {
    options: {},
    html: "",
    cspSource: "https://webview.vscode-cdn.net",
    asWebviewUri: (uri: { readonly path: string }) => ({
      toString: () => `vscode-resource:${uri.path}`,
    }),
    postMessage: (msg: ExtensionToWebviewMessage) => {
      posted.push(msg);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (fn: (msg: unknown) => void) => {
      messageHandler = fn;
      return { dispose: () => undefined };
    },
  };
  return {
    view: {
      viewType: "anywork.chatView",
      webview,
      visible: true,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      show: vi.fn(),
    },
    posted,
    triggerMessage: (msg: unknown) => messageHandler?.(msg),
  };
}

function createHost(
  client: AnyworkClient,
  persistedThreadId: ThreadId | null = null,
  overrides?: {
    readonly saveConnectionSettings?: (input: {
      readonly serverOrigin?: string;
      readonly credential?: string;
      readonly clearToken?: boolean;
    }) => Promise<void>;
  },
) {
  return new WebviewHost({
    context: {
      extensionUri: { fsPath: "/ext", path: "/ext", toString: () => "file:///ext" },
    } as never,
    client,
    workspaceBridge: createFakeWorkspaceBridge(),
    callbacks: {
      saveConnectionSettings: overrides?.saveConnectionSettings ?? (async () => undefined),
      getCliPairingLocation: () => null,
      getAutoCreateWorkspaceProject: () => true,
      getIncludeActiveSelectionDefault: () => true,
      getLocale: () => "en",
      persistSidebarThreadId: () => undefined,
      loadSidebarThreadId: () => persistedThreadId,
    },
  });
}

describe("WebviewHost", () => {
  it("builds strict nonce-based CSP HTML referencing bundled webview assets", () => {
    resetMockHarness();
    const html = buildWebviewHtml({
      webview: {
        options: {},
        html: "",
        cspSource: "https://webview.vscode-cdn.net",
        asWebviewUri: (uri) => ({ ...uri, toString: () => `vscode-resource:${uri.path}` }),
        postMessage: () => Promise.resolve(true),
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
      },
      extensionUri: { fsPath: "/ext", path: "/ext", toString: () => "file:///ext" } as never,
      paneKind: "sidebar",
      paneId: "sidebar",
    });

    expect(html).toContain("default-src 'none'");
    expect(html).toContain("font-src https://webview.vscode-cdn.net data:");
    expect(html).toContain('href="vscode-resource:/ext/dist/webview/webview.css"');
    expect(html).toContain('src="vscode-resource:/ext/dist/webview/webview.js"');
    const nonceMatch = /script-src 'nonce-([^']+)'/.exec(html);
    expect(nonceMatch?.[1]).toBeTruthy();
    expect(html).toContain(`nonce="${nonceMatch?.[1]}"`);
  });

  it("queues prefill and actions triggered before the sidebar view resolves and flushes them on ready", () => {
    resetMockHarness();
    const client = createFakeClient();
    const host = createHost(client);

    // Invoked before resolveWebviewView (e.g. context menu before user opens AnyWork sidebar)
    host.focusSidebar({
      type: "composerPrefill",
      text: "Explain this function",
      focus: true,
      includeSelection: true,
    });
    host.toggleHistoryInActivePane();

    expect(mockHarness.executedCommands[0]?.command).toBe("anywork.chatView.focus");

    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);

    // Nothing delivered before webview posts ready
    expect(sidebar.posted).toHaveLength(0);

    sidebar.triggerMessage({ type: "ready" });

    expect(sidebar.posted.map((m) => m.type)).toEqual([
      "state",
      "composerPrefill",
      "toggleHistory",
    ]);
    expect(sidebar.posted[1]).toMatchObject({
      type: "composerPrefill",
      text: "Explain this function",
      includeSelection: true,
    });
  });

  it("requires modal confirmation before deleting a thread", async () => {
    resetMockHarness({ warningConfirmResult: undefined });
    const deleteThread = vi.fn(async () => undefined);
    const client = createFakeClient({ deleteThread });
    const threadId = "thread-delete-me" as ThreadId;
    const host = createHost(client, threadId);

    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);
    sidebar.triggerMessage({ type: "ready" });

    // Dismissed modal must NOT delete
    sidebar.triggerMessage({ type: "deleteThread", threadId });
    await Promise.resolve();
    expect(mockHarness.warningCalls).toHaveLength(1);
    expect(deleteThread).not.toHaveBeenCalled();

    // Confirmed modal deletes the thread and resets every pane bound to it
    mockHarness.warningConfirmResult = "Delete";
    sidebar.triggerMessage({ type: "deleteThread", threadId });
    await Promise.resolve();
    await Promise.resolve();
    expect(deleteThread).toHaveBeenCalledWith(threadId);
    expect(host.getActiveThreadId()).toBeNull();
  });

  it("resets editor/sidebar panes and disposes side-question panels when a thread is removed", () => {
    resetMockHarness();
    const client = createFakeClient();
    const threadId = "thread-shared" as ThreadId;
    const host = createHost(client, threadId);

    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);
    sidebar.triggerMessage({ type: "ready" });

    host.openEditorPanel({ threadId, paneKind: "side_question" });
    expect(host.getActiveThreadId()).toBe(threadId);

    host.handleThreadRemoved(threadId);
    expect(host.getActiveThreadId()).toBeNull();
  });

  it("blocks non-http(s) URLs in openExternalUrl", async () => {
    resetMockHarness();
    const client = createFakeClient();
    const host = createHost(client);
    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);

    sidebar.triggerMessage({ type: "openExternalUrl", url: "javascript:alert(1)" });
    sidebar.triggerMessage({ type: "openExternalUrl", url: "file:///etc/passwd" });
    sidebar.triggerMessage({ type: "openExternalUrl", url: "https://example.com/docs" });
    await Promise.resolve();

    expect(mockHarness.openedExternalUrls).toEqual(["https://example.com/docs"]);
  });

  it("forks sibling side chats from the non-side-chat parent (even when unsubscribed) and reuses the existing side_question panel", async () => {
    resetMockHarness();
    const parentId = "thread-parent" as ThreadId;
    const firstSideId = "side-1" as ThreadId;
    const secondSideId = "side-2" as ThreadId;
    const forkSideChat = vi.fn(async () => secondSideId);

    const client = createFakeClient({
      forkSideChat,
      threads: [
        makeThreadSummary({ id: parentId, title: "Parent Thread" }),
        makeThreadSummary({
          id: firstSideId,
          title: "First Side",
          isSideChat: true,
          parentThreadId: parentId,
        }),
      ],
    });
    const host = createHost(client);

    // Open an existing side_question panel bound to firstSideId (parentId is NOT subscribed locally).
    host.openEditorPanel({
      threadId: firstSideId,
      paneKind: "side_question",
      parentThreadId: parentId,
    });
    expect(mockHarness.createdPanels).toHaveLength(1);
    const sidePanel = mockHarness.createdPanels[0]!;
    sidePanel._triggerMessage({ type: "ready" });

    // Clicking `+` inside the side_question panel must resolve to parentId, NOT firstSideId,
    // and must reuse the existing side_question panel instead of spawning another column.
    sidePanel._triggerMessage({ type: "openSideQuestion" });
    await Promise.resolve();
    await Promise.resolve();

    expect(forkSideChat).toHaveBeenCalledTimes(1);
    expect(forkSideChat).toHaveBeenCalledWith({ sourceThreadId: parentId });
    expect(mockHarness.createdPanels).toHaveLength(1);
    expect(sidePanel.reveal).toHaveBeenCalledTimes(1);
    expect(host.getActiveThreadId()).toBe(secondSideId);

    // Command-palette/keybinding trigger (no sourcePaneId) while the side_question pane is focused
    // must also reuse the existing side_question panel without creating another column.
    await host.openSideQuestion();
    expect(forkSideChat).toHaveBeenCalledTimes(2);
    expect(forkSideChat).toHaveBeenLastCalledWith({ sourceThreadId: parentId });
    expect(mockHarness.createdPanels).toHaveLength(1);

    // A deserialized/parentless side_question panel bound to a side chat whose summary carries
    // parentThreadId must be reused when opening a side question from the sidebar for that parent.
    const reloadedClient = createFakeClient({
      forkSideChat: vi.fn(async () => secondSideId),
      threads: [
        makeThreadSummary({ id: parentId, title: "Parent Thread" }),
        makeThreadSummary({
          id: firstSideId,
          title: "First Side",
          isSideChat: true,
          parentThreadId: parentId,
        }),
      ],
    });
    const reloadedHost = createHost(reloadedClient, parentId);
    const reloadedSidebar = createFakeSidebarView();
    reloadedHost.resolveWebviewView(reloadedSidebar.view as never);
    reloadedSidebar.triggerMessage({ type: "ready" });
    reloadedHost.openEditorPanel({ threadId: firstSideId, paneKind: "side_question" });
    const panelsBefore = mockHarness.createdPanels.length;

    reloadedSidebar.triggerMessage({ type: "openSideQuestion" });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockHarness.createdPanels).toHaveLength(panelsBefore);
  });

  it("resolves side-chat parent even when triggered from a sidebar showing a side chat and skips fork when parent is missing on server", async () => {
    resetMockHarness();
    const parentId = "thread-parent" as ThreadId;
    const sideId = "side-1" as ThreadId;
    const forkedId = "side-2" as ThreadId;
    const forkSideChat = vi.fn(async () => forkedId);

    const client = createFakeClient({
      forkSideChat,
      threads: [
        makeThreadSummary({ id: parentId, title: "Parent" }),
        makeThreadSummary({ id: sideId, isSideChat: true, parentThreadId: parentId }),
      ],
    });
    const host = createHost(client, sideId);
    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);
    sidebar.triggerMessage({ type: "ready" });

    sidebar.triggerMessage({ type: "openSideQuestion" });
    await Promise.resolve();
    await Promise.resolve();

    expect(forkSideChat).toHaveBeenCalledWith({ sourceThreadId: parentId });
    expect(mockHarness.createdPanels).toHaveLength(1);

    // Stale thread not present on server -> does not call forkSideChat, opens standalone side pane.
    const orphanFork = vi.fn(async () => "never" as ThreadId);
    const orphanClient = createFakeClient({ forkSideChat: orphanFork, threads: [] });
    const orphanHost = createHost(orphanClient, "thread-stale" as ThreadId);
    await orphanHost.openSideQuestion({ sourceThreadId: "thread-stale" as ThreadId });
    expect(orphanFork).not.toHaveBeenCalled();
  });

  it("uses editorContext captured at command time even when active editor snapshot is later null", async () => {
    resetMockHarness();
    const sentPayloads: Array<{ readonly text: string; readonly defaultTitle?: string }> = [];
    const sendMessage = vi.fn(
      async (input: {
        readonly threadId: ThreadId | null;
        readonly text: string;
        readonly defaultTitle?: string;
      }) => {
        sentPayloads.push({
          text: input.text,
          ...(input.defaultTitle !== undefined ? { defaultTitle: input.defaultTitle } : {}),
        });
        return { threadId: "thread-1" as ThreadId };
      },
    );
    const client = createFakeClient({ sendMessage });
    const host = createHost(client);
    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);
    sidebar.triggerMessage({ type: "ready" });

    const capturedEditor: EditorContextSnapshot = {
      relativePath: "src/math.ts",
      filePath: "/workspace/repo/src/math.ts",
      fileName: "math.ts",
      languageId: "typescript",
      selectionText: "export const pi = 3.14;",
      startLine: 1,
      endLine: 1,
    };
    sidebar.triggerMessage({
      type: "sendMessage",
      text: "Explain this",
      includeActiveSelection: true,
      mentionPaths: [],
      attachments: [],
      editorContext: capturedEditor,
    });
    await Promise.resolve();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sentPayloads[0]?.text).toContain('<vscode_selection file="src/math.ts:1-1"');
    expect(sentPayloads[0]?.text).toContain("export const pi = 3.14;");
    expect(sentPayloads[0]?.defaultTitle).toBe("Explain this");
  });

  it("does not pin auto-discovered server origin on clearToken or local pairing URL, and restores auto-discovery on empty origin", async () => {
    resetMockHarness();
    const saveConnectionSettings = vi.fn(async () => undefined);
    const client = createFakeClient({
      configuredServerOrigin: "",
      discoveredOrigin: "http://127.0.0.1:45678",
    });
    const host = createHost(client, null, { saveConnectionSettings });
    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);
    sidebar.triggerMessage({ type: "ready" });

    // Initial state snapshot exposes configuredServerOrigin separately from effective serverOrigin.
    const firstState = sidebar.posted[0];
    expect(firstState?.type).toBe("state");
    if (firstState?.type === "state") {
      expect(firstState.snapshot.serverOrigin).toBe("http://127.0.0.1:45678");
      expect(firstState.snapshot.configuredServerOrigin).toBe("");
      expect(firstState.snapshot.discoveredOrigin).toBe("http://127.0.0.1:45678");
    }

    sidebar.triggerMessage({ type: "saveConnection", clearToken: true });
    await Promise.resolve();
    expect(saveConnectionSettings).toHaveBeenLastCalledWith({ clearToken: true });

    sidebar.triggerMessage({
      type: "saveConnection",
      credential: "http://127.0.0.1:45678/pair#token=tok-local",
    });
    await Promise.resolve();
    expect(saveConnectionSettings).toHaveBeenLastCalledWith({ credential: "tok-local" });

    // When a pinned origin exists, submitting empty origin restores auto-discovery.
    const pinnedSave = vi.fn(async () => undefined);
    const pinnedClient = createFakeClient({
      configuredServerOrigin: "http://127.0.0.1:9999",
      discoveredOrigin: "http://127.0.0.1:45678",
    });
    const pinnedHost = createHost(pinnedClient, null, { saveConnectionSettings: pinnedSave });
    const pinnedSidebar = createFakeSidebarView();
    pinnedHost.resolveWebviewView(pinnedSidebar.view as never);
    pinnedSidebar.triggerMessage({ type: "saveConnection", serverOrigin: "" });
    await Promise.resolve();
    expect(pinnedSave).toHaveBeenCalledWith({ serverOrigin: "" });
  });

  it("supports renameThread via explicit title and native showInputBox prompt", async () => {
    resetMockHarness({ inputBoxResult: "Renamed via prompt" });
    const renameThread = vi.fn(async () => undefined);
    const threadId = "thread-rename" as ThreadId;
    const client = createFakeClient({
      renameThread,
      threads: [makeThreadSummary({ id: threadId, title: "Old Title" })],
    });
    const host = createHost(client, threadId);
    const sidebar = createFakeSidebarView();
    host.resolveWebviewView(sidebar.view as never);

    sidebar.triggerMessage({ type: "renameThread", threadId, title: "Explicit Title" });
    await Promise.resolve();
    expect(renameThread).toHaveBeenLastCalledWith(threadId, "Explicit Title");
    expect(mockHarness.inputBoxCalls).toHaveLength(0);

    sidebar.triggerMessage({ type: "renameThread", threadId });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockHarness.inputBoxCalls).toHaveLength(1);
    expect(renameThread).toHaveBeenLastCalledWith(threadId, "Renamed via prompt");

    // Cancelled input box does not dispatch rename.
    mockHarness.inputBoxResult = undefined;
    sidebar.triggerMessage({ type: "renameThread", threadId });
    await Promise.resolve();
    await Promise.resolve();
    expect(renameThread).toHaveBeenCalledTimes(2);
  });
});
