import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import type { OfficeSelectionPayload } from "./officeEditBridge";
import { buildOfficeBatchPayload, type OfficeStagedEditRequest } from "./officeEditRequest.logic";

function revokeItemPreviewUrl(item: OfficeStagedEditRequest): void {
  if (item.imagePreviewUrl) {
    URL.revokeObjectURL(item.imagePreviewUrl);
  }
}

export function useOfficeEditQueue(
  onSendToChat: ((payload: OfficeSelectionPayload) => void) | undefined,
) {
  const [items, setItems] = useState<ReadonlyArray<OfficeStagedEditRequest>>([]);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const itemsRef = useRef<ReadonlyArray<OfficeStagedEditRequest>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep ref aligned for unmount cleanup and stable callbacks without reading refs during render.
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Revoke any staged crop preview object URLs when the viewer unmounts.
  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        revokeItemPreviewUrl(item);
      }
    };
  }, []);

  const addItem = useStableCallback(
    (
      item: OfficeStagedEditRequest,
      options?: { readonly sendImmediately?: boolean | undefined },
    ) => {
      const prepared: OfficeStagedEditRequest =
        item.imageBlob && !item.imagePreviewUrl
          ? { ...item, imagePreviewUrl: URL.createObjectURL(item.imageBlob) }
          : item;

      if (options?.sendImmediately) {
        const batch = [...itemsRef.current, prepared];
        const payload = buildOfficeBatchPayload(batch, { autoSend: true });
        if (payload && onSendToChat) {
          onSendToChat(payload);
        }
        for (const entry of batch) {
          revokeItemPreviewUrl(entry);
        }
        setItems([]);
        setActiveItemId(null);
        setListOpen(false);
        return;
      }

      setItems((prev) => [...prev, prepared]);
      setActiveItemId(prepared.id);
    },
  );

  const updateInstruction = useStableCallback((id: string, instruction: string) => {
    const trimmed = instruction.trim();
    if (!trimmed) return;
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, instruction: trimmed } : item)),
    );
  });

  const removeItem = useStableCallback((id: string) => {
    setItems((prev) => {
      const removed = prev.find((item) => item.id === id);
      if (removed) revokeItemPreviewUrl(removed);
      const next = prev.filter((item) => item.id !== id);
      if (next.length === 0) {
        setActiveItemId(null);
        setListOpen(false);
      } else if (activeItemId === id) {
        setActiveItemId(next[next.length - 1]?.id ?? null);
      }
      return next;
    });
  });

  const clearAll = useStableCallback(() => {
    for (const item of itemsRef.current) {
      revokeItemPreviewUrl(item);
    }
    setItems([]);
    setActiveItemId(null);
    setListOpen(false);
  });

  const sendAll = useStableCallback(() => {
    const current = itemsRef.current;
    if (current.length === 0 || !onSendToChat) return;
    const payload = buildOfficeBatchPayload(current, { autoSend: true });
    if (!payload) return;
    onSendToChat(payload);
    for (const item of current) {
      revokeItemPreviewUrl(item);
    }
    setItems([]);
    setActiveItemId(null);
    setListOpen(false);
  });

  return {
    items,
    activeItemId,
    listOpen,
    setActiveItemId,
    setListOpen,
    addItem,
    updateInstruction,
    removeItem,
    clearAll,
    sendAll,
  };
}
