import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import type { OutputRevealTarget } from "../work/workOutputModel";

export interface ThreadOutputRevealRequest {
  readonly threadKey: string;
  readonly requestId: number;
  readonly target: OutputRevealTarget;
}

interface ThreadOutputRevealStoreState {
  readonly pending: ThreadOutputRevealRequest | null;
  readonly nextRequestId: number;
}

export const useThreadOutputRevealStore = create<ThreadOutputRevealStoreState>(() => ({
  pending: null,
  nextRequestId: 1,
}));

/**
 * Stages a one-shot timeline scroll/highlight request for an output file inside
 * `threadRef`. `MessagesTimeline` consumes it once the target row is located.
 */
export function requestThreadOutputReveal(
  threadRef: ScopedThreadRef,
  target: OutputRevealTarget,
): number {
  const threadKey = scopedThreadKey(threadRef);
  const requestId = useThreadOutputRevealStore.getState().nextRequestId;
  useThreadOutputRevealStore.setState({
    pending: { threadKey, requestId, target },
    nextRequestId: requestId + 1,
  });
  return requestId;
}

export function clearThreadOutputReveal(requestId?: number): void {
  useThreadOutputRevealStore.setState((state) => {
    if (state.pending === null) return state;
    if (requestId !== undefined && state.pending.requestId !== requestId) return state;
    return { ...state, pending: null };
  });
}

/** Drops any pending output reveal when navigation leaves its target thread. */
export function retainThreadOutputRevealForRoute(route: {
  readonly modalPage: boolean;
  readonly threadRef: ScopedThreadRef | null;
}): void {
  if (route.modalPage) return;
  const { pending } = useThreadOutputRevealStore.getState();
  const shownKey = route.threadRef ? scopedThreadKey(route.threadRef) : null;
  if (pending !== null && pending.threadKey !== shownKey) {
    useThreadOutputRevealStore.setState((state) => ({ ...state, pending: null }));
  }
}

export function useThreadOutputRevealRequest(
  threadRef: ScopedThreadRef | null,
): ThreadOutputRevealRequest | null {
  const targetKey = threadRef ? scopedThreadKey(threadRef) : null;
  return useThreadOutputRevealStore((state) =>
    targetKey !== null && state.pending?.threadKey === targetKey ? state.pending : null,
  );
}
