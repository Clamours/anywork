import type { ModelSelection, ProjectId, RuntimeMode, ThreadId } from "@t3tools/contracts";
import * as vscode from "vscode";

import type { VscodeLocale } from "../shared/protocol.ts";
import { AnyworkClient } from "./anyworkClient.ts";
import {
  classifyConfigureConnectionInput,
  deriveCliPairingLocation,
  readLocalDevAuthToken,
  resolveEffectiveServerOrigin,
  resolveSaveConnectionUpdate,
  type DiscoveredServerRecord,
} from "./serverDiscovery.ts";
import {
  EDITOR_PANEL_VIEW_TYPE,
  SIDEBAR_VIEW_ID,
  SIDE_QUESTION_PANEL_VIEW_TYPE,
  WebviewHost,
} from "./webviewHost.ts";
import { WorkspaceBridge } from "./workspaceBridge.ts";

const SECRET_TOKEN_KEY = "anywork.authToken";
const STORAGE_MODEL_KEY = "anywork.modelSelection";
const STORAGE_RUNTIME_MODE_KEY = "anywork.runtimeMode";
const STORAGE_PROJECT_ID_KEY = "anywork.projectId";
const STORAGE_SIDEBAR_THREAD_KEY = "anywork.sidebarThreadId";

function detectVscodeLocale(): VscodeLocale {
  const lang = (vscode.env.language ?? "en").toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel("AnyWork");
  context.subscriptions.push(outputChannel);

  let latestDiscoveredServer: DiscoveredServerRecord | null = null;
  let webviewHost: WebviewHost | null = null;

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBarItem.command = "anywork.focus";
  context.subscriptions.push(statusBarItem);

  const readConfig = () => vscode.workspace.getConfiguration("anywork");

  const workspaceBridge = new WorkspaceBridge(() => {
    webviewHost?.broadcastState();
  });
  context.subscriptions.push(workspaceBridge);

  const client = new AnyworkClient({
    getConnectionParams: async () => {
      const cfg = readConfig();
      const configuredOrigin = cfg.get<string>("serverOrigin", "");
      const autoDiscover = cfg.get<boolean>("autoDiscoverLocalServer", true);
      const workspaceRoot = workspaceBridge.getPrimaryWorkspaceFolder()?.root ?? null;
      const resolved = resolveEffectiveServerOrigin({
        configuredOrigin,
        autoDiscoverLocalServer: autoDiscover,
        workspaceRoot,
      });
      latestDiscoveredServer = resolved.discovered;

      const storedToken = (await context.secrets.get(SECRET_TOKEN_KEY))?.trim() || null;
      const devToken = storedToken
        ? null
        : readLocalDevAuthToken({ workspaceRoot, serverOrigin: resolved.origin });

      return {
        serverOrigin: resolved.origin,
        configuredServerOrigin: configuredOrigin.trim(),
        discoveredOrigin: resolved.discovered?.origin ?? null,
        credential: storedToken ?? devToken,
        hasStoredToken: storedToken !== null,
        workspaceRoot,
      };
    },
    storage: {
      getStoredModelSelection: () =>
        context.globalState.get<ModelSelection>(STORAGE_MODEL_KEY) ?? null,
      saveStoredModelSelection: (selection) => {
        void context.globalState.update(STORAGE_MODEL_KEY, selection);
      },
      getStoredRuntimeMode: () =>
        context.globalState.get<RuntimeMode>(STORAGE_RUNTIME_MODE_KEY) ?? null,
      saveStoredRuntimeMode: (mode) => {
        void context.globalState.update(STORAGE_RUNTIME_MODE_KEY, mode);
      },
      getStoredProjectId: () => context.workspaceState.get<string>(STORAGE_PROJECT_ID_KEY) ?? null,
      saveStoredProjectId: (projectId: ProjectId) => {
        void context.workspaceState.update(STORAGE_PROJECT_ID_KEY, projectId);
      },
      saveExchangedToken: async (token: string) => {
        await context.secrets.store(SECRET_TOKEN_KEY, token);
      },
    },
    onStateChange: () => {
      updateStatusBar();
      webviewHost?.broadcastState();
    },
    onThreadRemoved: (threadId) => {
      webviewHost?.handleThreadRemoved(threadId);
    },
    log: (line) => {
      outputChannel.appendLine(`[${new Date().toISOString()}] ${line}`);
    },
  });
  context.subscriptions.push(client);

  const updateStatusBar = () => {
    const show = readConfig().get<boolean>("showStatusBarItem", true);
    if (!show) {
      statusBarItem.hide();
      return;
    }
    const snap = client.getSharedSnapshot();
    const running = client.getActiveRunningCount();
    const needsApproval = client.hasAnyPendingApproval();

    if (snap.connectionStatus === "connected") {
      if (needsApproval) {
        statusBarItem.text = "$(bell-dot) AnyWork: Approval needed";
        statusBarItem.tooltip = `Connected to ${snap.environmentLabel} (${snap.serverOrigin})`;
      } else if (running > 0) {
        statusBarItem.text = `$(sync~spin) AnyWork (${running})`;
        statusBarItem.tooltip = `${running} active run(s) on ${snap.environmentLabel}`;
      } else {
        statusBarItem.text = "$(comment-discussion) AnyWork";
        statusBarItem.tooltip = `Connected to ${snap.environmentLabel} (${snap.serverOrigin})`;
      }
    } else if (snap.connectionStatus === "auth_required") {
      statusBarItem.text = "$(key) AnyWork: Pair";
      statusBarItem.tooltip = "Click to pair with your AnyWork server";
    } else if (snap.connectionStatus === "connecting") {
      statusBarItem.text = "$(sync~spin) AnyWork";
      statusBarItem.tooltip = `Connecting to ${snap.serverOrigin || "AnyWork server"}...`;
    } else {
      statusBarItem.text = "$(plug) AnyWork: Offline";
      statusBarItem.tooltip = snap.errorMessage || "Disconnected from AnyWork server";
    }
    statusBarItem.show();
  };

  const saveConnectionSettings = async (input: {
    readonly serverOrigin?: string;
    readonly credential?: string;
    readonly clearToken?: boolean;
  }) => {
    if (input.serverOrigin !== undefined) {
      const trimmedOrigin = input.serverOrigin.trim();
      await readConfig().update("serverOrigin", trimmedOrigin, true);
    }
    if (input.clearToken) {
      await context.secrets.delete(SECRET_TOKEN_KEY);
    } else if (input.credential && input.credential.trim().length > 0) {
      await context.secrets.store(SECRET_TOKEN_KEY, input.credential.trim());
    }
    client.reconnect();
  };

  webviewHost = new WebviewHost({
    context,
    client,
    workspaceBridge,
    callbacks: {
      saveConnectionSettings,
      getCliPairingLocation: () => deriveCliPairingLocation(latestDiscoveredServer),
      getAutoCreateWorkspaceProject: () =>
        readConfig().get<boolean>("autoCreateWorkspaceProject", true),
      getIncludeActiveSelectionDefault: () =>
        readConfig().get<boolean>("includeActiveSelectionByDefault", true),
      getLocale: detectVscodeLocale,
      persistSidebarThreadId: (threadId) => {
        void context.workspaceState.update(STORAGE_SIDEBAR_THREAD_KEY, threadId);
      },
      loadSidebarThreadId: () =>
        context.workspaceState.get<ThreadId>(STORAGE_SIDEBAR_THREAD_KEY) ?? null,
    },
  });
  context.subscriptions.push(webviewHost);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW_ID, webviewHost, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(EDITOR_PANEL_VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state) => {
        webviewHost?.deserializePanel(panel, "editor", state);
      },
    }),
    vscode.window.registerWebviewPanelSerializer(SIDE_QUESTION_PANEL_VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state) => {
        webviewHost?.deserializePanel(panel, "side_question", state);
      },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("anywork.focus", () => {
      webviewHost?.focusSidebar({ type: "composerPrefill", focus: true });
    }),
    vscode.commands.registerCommand("anywork.newThread", () => {
      webviewHost?.startNewThreadInActivePane();
    }),
    vscode.commands.registerCommand("anywork.openSideQuestion", () => {
      void webviewHost?.openSideQuestion();
    }),
    vscode.commands.registerCommand("anywork.openInEditor", () => {
      webviewHost?.openEditorPanel({
        threadId: webviewHost.getActiveThreadId(),
        paneKind: "editor",
        viewColumn: vscode.ViewColumn.Active,
      });
    }),
    vscode.commands.registerCommand("anywork.showThreadHistory", () => {
      webviewHost?.toggleHistoryInActivePane();
    }),
    vscode.commands.registerCommand("anywork.addSelectionToChat", () => {
      const capturedEditor = workspaceBridge.captureActiveEditorSnapshot();
      webviewHost?.focusSidebar({
        type: "composerPrefill",
        focus: true,
        includeSelection: true,
        ...(capturedEditor ? { editorContext: capturedEditor } : {}),
      });
    }),
    vscode.commands.registerCommand("anywork.askAboutSelection", async () => {
      const capturedEditor = workspaceBridge.captureActiveEditorSnapshot();
      const question = await vscode.window.showInputBox({
        title: "AnyWork: Ask About Selection",
        placeHolder: "What would you like to ask about the selected code?",
      });
      if (!question?.trim()) return;
      webviewHost?.focusSidebar({
        type: "composerPrefill",
        text: question.trim(),
        includeSelection: true,
        autoSend: true,
        ...(capturedEditor ? { editorContext: capturedEditor } : {}),
      });
    }),
    vscode.commands.registerCommand("anywork.explainSelection", () => {
      const capturedEditor = workspaceBridge.captureActiveEditorSnapshot();
      const locale = detectVscodeLocale();
      void webviewHost?.openSideQuestion({
        initialPrompt:
          locale === "zh"
            ? "请解释这段选中代码的逻辑与关键细节。"
            : "Explain the selected code and its key details.",
        includeSelection: true,
        autoSend: true,
        ...(capturedEditor ? { editorContext: capturedEditor } : {}),
      });
    }),
    vscode.commands.registerCommand("anywork.switchProject", async () => {
      const snap = client.getSharedSnapshot();
      const workspace = workspaceBridge.getPrimaryWorkspaceFolder();
      const items: Array<
        vscode.QuickPickItem & { readonly projectId?: ProjectId; readonly create?: boolean }
      > = snap.projects.map((project) => ({
        label: project.title,
        description: project.id === snap.boundProjectId ? "Active" : "",
        detail: project.workspaceRoot,
        projectId: project.id,
      }));
      if (workspace) {
        items.push({
          label: `$(add) Create project for "${workspace.name}"`,
          detail: workspace.root,
          create: true,
        });
      }
      const picked = await vscode.window.showQuickPick(items, {
        title: "Select AnyWork Project",
        placeHolder: "Choose which AnyWork project this VS Code window binds to",
      });
      if (!picked) return;
      if (picked.create && workspace) {
        await client.createProjectForWorkspace(workspace.root, workspace.name);
      } else if (picked.projectId) {
        client.selectProject(picked.projectId);
      }
    }),
    vscode.commands.registerCommand("anywork.configureConnection", async () => {
      const snap = client.getSharedSnapshot();
      const configuredOrigin = readConfig().get<string>("serverOrigin", "").trim();
      const rawInput = await vscode.window.showInputBox({
        title: "Connect to AnyWork Server",
        prompt:
          "Enter an AnyWork server URL (leave empty to auto-discover local server) or paste a full /pair#token=... URL",
        placeHolder: snap.discoveredOrigin
          ? `Auto-discover (${snap.discoveredOrigin})`
          : "Leave empty to auto-discover local server",
        value: configuredOrigin,
        ignoreFocusOut: true,
      });
      if (rawInput === undefined) return;
      const classified = classifyConfigureConnectionInput(rawInput);
      const rawServerOrigin = classified.serverOrigin;
      let rawCredential = classified.credential;
      if (!rawCredential) {
        const tokenInput = await vscode.window.showInputBox({
          title: "AnyWork Pairing / Access Token",
          prompt:
            "Paste a pairing token (leave empty to keep existing token or unauthenticated local server)",
          password: true,
          ignoreFocusOut: true,
        });
        if (tokenInput === undefined) return;
        const trimmedToken = tokenInput.trim();
        if (trimmedToken.length > 0) {
          rawCredential = trimmedToken;
        }
      }
      const update = resolveSaveConnectionUpdate({
        ...(rawServerOrigin !== undefined ? { serverOrigin: rawServerOrigin } : {}),
        ...(rawCredential !== undefined ? { credential: rawCredential } : {}),
        configuredServerOrigin: configuredOrigin,
        discoveredOrigin: snap.discoveredOrigin,
      });
      await saveConnectionSettings(update);
    }),
    vscode.commands.registerCommand("anywork.reconnect", () => {
      client.reconnect();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("anywork.showStatusBarItem")) {
        updateStatusBar();
      }
      if (
        event.affectsConfiguration("anywork.serverOrigin") ||
        event.affectsConfiguration("anywork.autoDiscoverLocalServer")
      ) {
        client.reconnect();
      }
      if (event.affectsConfiguration("anywork")) {
        webviewHost?.broadcastState();
      }
    }),
  );

  updateStatusBar();
  client.start();
}

export function deactivate(): void {
  // All resources are cleaned up via context.subscriptions.
}
