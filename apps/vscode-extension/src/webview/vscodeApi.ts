import type {
  ExtensionToWebviewMessage,
  PaneKind,
  WebviewToExtensionMessage,
} from "../shared/protocol.ts";

interface VsCodeWebviewHandle {
  postMessage(message: WebviewToExtensionMessage): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): T;
}

declare function acquireVsCodeApi(): VsCodeWebviewHandle;

let cachedApi: VsCodeWebviewHandle | null = null;

function resolveApi(): VsCodeWebviewHandle {
  if (cachedApi) return cachedApi;
  if (typeof acquireVsCodeApi === "function") {
    cachedApi = acquireVsCodeApi();
    return cachedApi;
  }
  let memoryState: unknown = undefined;
  cachedApi = {
    postMessage: () => {},
    getState: <T>() => memoryState as T | undefined,
    setState: <T>(state: T) => {
      memoryState = state;
      return state;
    },
  };
  return cachedApi;
}

export function postToExtension(message: WebviewToExtensionMessage): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- VS Code webview handle takes one argument, not Window.postMessage.
  resolveApi().postMessage(message);
}

export function persistWebviewPanelState(state: {
  readonly threadId: string | null;
  readonly parentThreadId: string | null;
}): void {
  resolveApi().setState(state);
}

export function subscribeExtensionMessages(
  listener: (message: ExtensionToWebviewMessage) => void,
): () => void {
  const handler = (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (typeof data !== "object" || data === null || !("type" in data)) return;
    listener(data as ExtensionToWebviewMessage);
  };
  window.addEventListener("message", handler);
  return () => window.removeEventListener("message", handler);
}

export function detectInitialPaneKind(): PaneKind {
  const raw = document.body.dataset.paneKind;
  if (raw === "editor" || raw === "side_question") return raw;
  return "sidebar";
}
