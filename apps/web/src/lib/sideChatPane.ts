import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { OrchestrationV2ThreadShell, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import type { ToolCallDiffTarget } from "../diffPanelStore";
import { useRightPanelStore } from "../rightPanelStore";
import { requestWorkspaceFocus } from "./workspaceFocus";

/** Whether an event started in the side chat pane (`data-side-chat-pane`), which the main chat ignores. */
export function isInSideChatPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-side-chat-pane]") !== null;
}

/** Moves focus into the specified side chat pane's composer input once mounted. */
export function focusSideChatComposer(threadId: ThreadId): void {
  requestWorkspaceFocus({
    area: "panel",
    selector: `[data-side-chat-pane="${CSS.escape(threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
  });
}

/** Locates the main chat timeline's citation viewport, ignoring any embedded side chat pane. */
export function findMainCitationViewport(root: ParentNode | null): HTMLElement | null {
  if (!root) return null;
  for (const element of root.querySelectorAll<HTMLElement>(
    '[data-assistant-citation-viewport="true"]',
  )) {
    if (!isInSideChatPane(element)) return element;
  }
  return null;
}

const NEW_SIDE_CHAT_EVENT = "t3code:new-side-chat";

/** Requests the active main chat for `threadKey` to start a new side question. */
export function dispatchNewSideChat(threadKey: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string>(NEW_SIDE_CHAT_EVENT, { detail: threadKey }));
}

export function subscribeNewSideChat(listener: (threadKey: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<string>).detail;
    if (typeof detail === "string") listener(detail);
  };
  window.addEventListener(NEW_SIDE_CHAT_EVENT, handler);
  return () => window.removeEventListener(NEW_SIDE_CHAT_EVENT, handler);
}

/**
 * Opens an embedded side chat's tool diffs in its parent's diff panel and runs its shell commands
 * in the parent's terminal drawer, since the embedded view hides its own. Other panel actions reach
 * the parent through `hostRightPanel`; diff selection and the drawer are not panel state.
 */
export interface SideChatParentPanel {
  readonly openToolDiff: (target: ToolCallDiffTarget) => void;
  readonly runShellCommand: (command: string) => void;
}

/**
 * Where opening `threadRef` should route. A side chat shows as a tab of its parent, so this opens
 * that tab and returns the parent; any other thread returns `threadRef`.
 */
export function resolveThreadOpenRoute(
  threadRef: ScopedThreadRef,
  thread: Pick<OrchestrationV2ThreadShell, "lineage"> | null,
): ScopedThreadRef {
  const parentThreadId = thread?.lineage.sideChat === true ? thread.lineage.parentThreadId : null;
  if (parentThreadId === null) return threadRef;
  const parentRef = scopeThreadRef(threadRef.environmentId, parentThreadId);
  useRightPanelStore.getState().openSideChat(parentRef, threadRef.threadId);
  return parentRef;
}
