import { useEffect, useRef, useState } from "react";
import type { OfficeHostApp } from "@t3tools/contracts";

import { ApprovalCard } from "./components/ApprovalCard.tsx";
import { ConnectionBar } from "./components/ConnectionBar.tsx";
import {
  ConnectionSettingsPanel,
  type AddinConnectionSettings,
} from "./components/ConnectionSettingsPanel.tsx";
import { RuntimeApprovalCard } from "./components/RuntimeApprovalCard.tsx";
import { TaskPaneChat } from "./components/TaskPaneChat.tsx";
import { ThreadHistoryDrawer } from "./components/ThreadHistoryDrawer.tsx";
import { createExcelHostAdapter, createStandalonePreviewAdapter } from "./hosts/excelAdapter.ts";
import { createPowerPointHostAdapter } from "./hosts/powerpointAdapter.ts";
import { createWordHostAdapter } from "./hosts/wordAdapter.ts";
import {
  startOfficeBridge,
  type OfficeBridgeController,
  type OfficeBridgeSnapshot,
} from "./hosts/officeBridge.ts";
import { detectAddinLocale, getAddinStrings } from "./lib/i18n.ts";

const SETTINGS_STORAGE_KEY = "anywork.officeAddin.connection";
const TRACK_CHANGES_STORAGE_KEY = "anywork.officeAddin.trackChangesDefault";

function loadStoredTrackChangesDefault(): boolean {
  try {
    const raw = window.localStorage.getItem(TRACK_CHANGES_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
  return true;
}

function saveStoredTrackChangesDefault(enabled: boolean): void {
  try {
    window.localStorage.setItem(TRACK_CHANGES_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
}

function loadStoredSettings(): AddinConnectionSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AddinConnectionSettings>;
      return {
        serverOrigin: typeof parsed.serverOrigin === "string" ? parsed.serverOrigin : "",
        pairingToken: typeof parsed.pairingToken === "string" ? parsed.pairingToken : "",
      };
    }
  } catch {
    // Ignore storage errors in sandboxed webviews.
  }
  return { serverOrigin: "", pairingToken: "" };
}

function isDarkHexColor(color: string | undefined): boolean | null {
  if (!color) return null;
  const match = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  const hex = match[1]!;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}

function syncDocumentTheme() {
  const themeParam =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("theme")?.toLowerCase()
      : null;
  if (themeParam === "dark" || themeParam === "light") {
    document.documentElement.classList.toggle("dark", themeParam === "dark");
    return;
  }
  const officeBg = window.Office?.context?.officeTheme?.bodyBackgroundColor;
  const officeDark = isDarkHexColor(officeBg);
  const prefersDark =
    officeDark ?? window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  document.documentElement.classList.toggle("dark", prefersDark);
}

function detectInitialHostApp(): OfficeHostApp {
  if (typeof window === "undefined") return "excel";
  const param = new URLSearchParams(window.location.search).get("host")?.toLowerCase();
  if (param === "word" || param === "powerpoint" || param === "excel") {
    return param;
  }
  return "excel";
}

const INITIAL_SNAPSHOT: OfficeBridgeSnapshot = {
  status: "connecting",
  environmentLabel: "Local T3",
  errorMessage: null,
  reconnectErrorDetail: null,
  projects: [],
  boundProjectId: null,
  recentThreads: [],
  activeThreadId: null,
  selection: null,
  operations: [],
  pendingApproval: null,
  pendingRuntimeApproval: null,
  messages: [],
  isRunning: false,
  providers: [],
  serverSettings: null,
  managedPolicy: null,
  modelFavorites: [],
  runtimeMode: "auto-accept-edits",
  defaultRuntimeMode: null,
  availableModels: [],
  selectedModel: null,
};

export function TaskPaneApp() {
  const [settings, setSettings] = useState<AddinConnectionSettings>(loadStoredSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [attachSelection, setAttachSelection] = useState(true);
  const [trackChangesDefault, setTrackChangesDefault] = useState(loadStoredTrackChangesDefault);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [hostApp, setHostApp] = useState<OfficeHostApp>(detectInitialHostApp);
  const [isLiveHost, setIsLiveHost] = useState(false);
  const [locale, setLocale] = useState(() => detectAddinLocale());
  const [snapshot, setSnapshot] = useState<OfficeBridgeSnapshot>(INITIAL_SNAPSHOT);
  const controllerRef = useRef<OfficeBridgeController | null>(null);
  const trackChangesDefaultRef = useRef(trackChangesDefault);

  const strings = getAddinStrings(locale);

  useEffect(() => {
    syncDocumentTheme();
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const handleChange = () => syncDocumentTheme();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let activeController: OfficeBridgeController | null = null;
    const revision = connectionRevision;

    const boot = async () => {
      if (revision < 0) return;
      let resolvedHost: OfficeHostApp = detectInitialHostApp();
      let hostReady = false;
      if (typeof window.Office?.onReady === "function") {
        try {
          const info = await window.Office.onReady();
          const normalized = String(info?.host ?? "").toLowerCase();
          if (normalized.includes("word")) {
            resolvedHost = "word";
            hostReady = typeof window.Word?.run === "function";
          } else if (normalized.includes("powerpoint")) {
            resolvedHost = "powerpoint";
            hostReady = typeof window.PowerPoint?.run === "function";
          } else if (normalized.includes("excel")) {
            resolvedHost = "excel";
            hostReady = typeof window.Excel?.run === "function";
          }
        } catch {
          hostReady = false;
        }
      }
      if (cancelled) return;
      syncDocumentTheme();
      setLocale(detectAddinLocale());
      setHostApp(resolvedHost);
      setIsLiveHost(hostReady);

      const adapter = hostReady
        ? resolvedHost === "word"
          ? createWordHostAdapter()
          : resolvedHost === "powerpoint"
            ? createPowerPointHostAdapter()
            : createExcelHostAdapter()
        : createStandalonePreviewAdapter(resolvedHost);

      activeController = startOfficeBridge({
        adapter,
        serverOrigin: settings.serverOrigin,
        pairingToken: settings.pairingToken,
        initialTrackChangesDefault: trackChangesDefaultRef.current,
        onSnapshot: (next) => {
          if (!cancelled) setSnapshot(next);
        },
      });
      controllerRef.current = activeController;
    };

    void boot();

    return () => {
      cancelled = true;
      activeController?.dispose();
      if (controllerRef.current === activeController) {
        controllerRef.current = null;
      }
    };
  }, [settings.serverOrigin, settings.pairingToken, connectionRevision]);

  const handleSaveSettings = (next: AddinConnectionSettings) => {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures.
    }
    setSettings(next);
    setSettingsOpen(false);
  };

  const attachedBanner = snapshot.pendingApproval ? (
    <ApprovalCard
      prompt={snapshot.pendingApproval}
      strings={strings}
      onApprove={() => controllerRef.current?.resolveApproval(true)}
      onReject={() => controllerRef.current?.resolveApproval(false)}
    />
  ) : snapshot.pendingRuntimeApproval ? (
    <RuntimeApprovalCard
      request={snapshot.pendingRuntimeApproval}
      strings={strings}
      onRespond={(decision) => {
        const req = snapshot.pendingRuntimeApproval;
        if (!req) return;
        void controllerRef.current?.respondToRuntimeApproval(req.requestId, decision);
      }}
    />
  ) : null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      <ConnectionBar
        hostApp={hostApp}
        {...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {})}
        isLiveHost={isLiveHost}
        status={snapshot.status}
        environmentLabel={snapshot.environmentLabel}
        projects={snapshot.projects}
        boundProjectId={snapshot.boundProjectId}
        settingsOpen={settingsOpen}
        historyOpen={historyOpen}
        hasMessages={snapshot.messages.length > 0}
        strings={strings}
        onSelectProject={(projectId) => controllerRef.current?.selectProject(projectId)}
        onToggleSettings={() => {
          setSettingsOpen((open) => !open);
          setHistoryOpen(false);
        }}
        onToggleHistory={() => {
          setHistoryOpen((open) => !open);
          setSettingsOpen(false);
        }}
        onNewThread={() => controllerRef.current?.resetThread()}
      />

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {settingsOpen && (
          <ConnectionSettingsPanel
            settings={settings}
            errorMessage={snapshot.errorMessage}
            diagnosticDetail={snapshot.reconnectErrorDetail}
            strings={strings}
            onSave={handleSaveSettings}
            onClose={() => setSettingsOpen(false)}
          />
        )}

        {historyOpen && (
          <ThreadHistoryDrawer
            threads={snapshot.recentThreads}
            activeThreadId={snapshot.activeThreadId}
            hostApp={hostApp}
            {...(snapshot.documentTitle ? { documentTitle: snapshot.documentTitle } : {})}
            {...(snapshot.documentUrl ? { documentUrl: snapshot.documentUrl } : {})}
            strings={strings}
            onSelectThread={(threadId) => controllerRef.current?.openThread(threadId)}
            onNewThread={() => controllerRef.current?.resetThread()}
            onClose={() => setHistoryOpen(false)}
          />
        )}

        <TaskPaneChat
          hostApp={hostApp}
          messages={snapshot.messages}
          operations={snapshot.operations}
          isRunning={snapshot.isRunning}
          status={snapshot.status}
          errorMessage={settingsOpen ? null : snapshot.errorMessage}
          selection={snapshot.selection}
          attachSelection={attachSelection}
          trackChangesDefault={trackChangesDefault}
          providers={snapshot.providers}
          serverSettings={snapshot.serverSettings}
          managedPolicy={snapshot.managedPolicy}
          boundProjectId={snapshot.boundProjectId}
          availableModels={snapshot.availableModels}
          selectedModel={snapshot.selectedModel}
          serverDefaultModelSelection={snapshot.serverDefaultModelSelection ?? null}
          modelFavorites={snapshot.modelFavorites}
          runtimeMode={snapshot.runtimeMode}
          strings={strings}
          attachedBanner={attachedBanner}
          onToggleAttachSelection={() =>
            setAttachSelection((value) => {
              const next = !value;
              controllerRef.current?.setShareSelection(next);
              return next;
            })
          }
          onToggleTrackChanges={() =>
            setTrackChangesDefault((value) => {
              const next = !value;
              trackChangesDefaultRef.current = next;
              saveStoredTrackChangesDefault(next);
              controllerRef.current?.setTrackChangesDefault(next);
              return next;
            })
          }
          onUploadAttachment={async (file) => {
            const ctrl = controllerRef.current;
            if (!ctrl) throw new Error("Not connected to T3 server.");
            return ctrl.uploadAttachment(file);
          }}
          onDeleteAttachment={(attachmentId) => {
            void controllerRef.current?.deleteAttachment(attachmentId);
          }}
          onSelectModel={(selection) => {
            controllerRef.current?.selectModel(selection);
          }}
          onToggleFavoriteModel={(instanceId, model) => {
            void controllerRef.current?.toggleFavoriteModel(instanceId, model);
          }}
          onSelectRuntimeMode={(mode) => {
            controllerRef.current?.selectRuntimeMode(mode);
          }}
          onRefreshModelCatalog={() => {
            controllerRef.current?.refreshModelCatalog();
          }}
          onSend={(text, attachments) => {
            void controllerRef.current?.sendMessage(text, attachSelection, attachments);
          }}
          onStop={() => {
            void controllerRef.current?.stopRun();
          }}
          onReconnect={() => setConnectionRevision((n) => n + 1)}
          onOpenSettings={() => {
            setSettingsOpen(true);
            setHistoryOpen(false);
          }}
          onNavigate={(target) => {
            void controllerRef.current?.navigate(target);
          }}
          onLoadAllSteps={(entry) => {
            void controllerRef.current?.loadOperationSteps(entry);
          }}
        />
      </div>
    </div>
  );
}
