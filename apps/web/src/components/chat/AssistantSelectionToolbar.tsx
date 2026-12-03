import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon } from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { formatShortcutLabel } from "~/keybindings";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import { isMacPlatform } from "~/lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { BackgroundThreadContext } from "./backgroundThread";

const CITE_SHORTCUT = {
  key: "l",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: true,
} as const;

export function AssistantSelectionToolbar({
  viewport,
  threadRef,
  onCite,
  onSideQuestion,
  sideQuestionShortcutLabel,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
  onSideQuestion?: ((citation: AssistantCitation) => void) | undefined;
  sideQuestionShortcutLabel?: string | null | undefined;
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    position: SelectionActionPoint;
    sourceAnchor: AssistantCitationSourceAnchor;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const gt = useGT();

  const tooLong =
    selection !== null && selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = () => {
    if (!selection || tooLong || !onCite(selection.citation, selection.sourceAnchor)) return false;
    window.getSelection()?.removeAllRanges();
    dismiss();
    return true;
  };
  const askSideQuestion = () => {
    if (!selection || tooLong || !onSideQuestion) return false;
    const { citation } = selection;
    window.getSelection()?.removeAllRanges();
    dismiss();
    onSideQuestion(citation);
    return true;
  };

  const handleGlobalKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection || event.isComposing || event.defaultPrevented) return;
    const isModL =
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "l" &&
      (isMacPlatform(navigator.platform)
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey);
    if (isModL && !tooLong && !isEditableFocused(event.target)) {
      if (cite()) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      toolbar.contains(event.target as Node)
    ) {
      return;
    }
    const firstButton = toolbar.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (!firstButton) return;
    event.preventDefault();
    event.stopPropagation();
    firstButton.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps its position inside the window before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const rect = toolbar.getBoundingClientRect();
    toolbar.style.left = `${Math.max(8, Math.min(selection.position.x, window.innerWidth - rect.width - 8))}px`;
    toolbar.style.top = `${Math.max(8, Math.min(selection.position.y, window.innerHeight - rect.height - 8))}px`;
  }, [selection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const nativeSelection = window.getSelection();
      const captured = captureAssistantTextSelection(viewport, nativeSelection);
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !messageId) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.range.commonAncestorContainer;
      const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!captured.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.range.startContainer) {
          fragment.setStart(node, captured.range.startOffset);
        }
        if (node === captured.range.endContainer) {
          fragment.setEnd(node, captured.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      const rects = captured.range.getClientRects();
      const pointerOnText =
        pointer !== null &&
        Array.from(rects).some(
          (line) =>
            pointer.x >= line.left - 8 &&
            pointer.x <= line.right + 8 &&
            pointer.y >= line.top - 8 &&
            pointer.y <= line.bottom + 8,
        );
      setSelection({
        sourceAnchor: { source: captured.source, range: captured.range, viewport },
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(messageId),
          ...captured.selector,
        },
        position: resolveSelectionActionPosition({
          bounds: viewportRect,
          selectionRect: rects.item(rects.length - 1) ?? rect,
          pointer: pointerOnText ? pointer : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const onKeyDown = (event: KeyboardEvent) => handleGlobalKeyDown(event);
    // Tab and Mod+L belong to the foreground chat; a background timeline only follows its selection.
    if (!backgroundThread) document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [backgroundThread, threadRef, viewport]);

  if (!selection) return null;

  const citeShortcutLabel = formatShortcutLabel(CITE_SHORTCUT);
  const showSideQuestion = onSideQuestion !== undefined && !tooLong;

  const handleToolbarKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      dismiss();
      return;
    }
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const buttons = Array.from(
        toolbarRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
      );
      if (buttons.length < 2) return;
      const currentIndex = buttons.indexOf(event.target as HTMLButtonElement);
      if (currentIndex === -1) return;
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      buttons[(currentIndex + delta + buttons.length) % buttons.length]?.focus({
        preventScroll: true,
      });
    }
  };

  return createPortal(
    showSideQuestion ? (
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label={gt("Selection actions")}
        className="surface-glass fixed z-50 flex max-w-[calc(100vw-1rem)] items-center gap-0.5 rounded-xl border border-border/60 p-0.5 shadow-sm"
        style={{ left: selection.position.x, top: selection.position.y }}
        onPointerDown={(event) => event.preventDefault()}
        onKeyDown={handleToolbarKeyDown}
      >
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={gt("Cite selection in composer")}
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          <span>{gt("Cite", { $context: "verb, button that quotes the selected text" })}</span>
          <Kbd>{citeShortcutLabel}</Kbd>
        </Button>
        <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border/70" />
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={gt("Ask a side question about selection")}
          onClick={askSideQuestion}
        >
          <MessagesSquareIcon aria-hidden="true" className="size-3.5" />
          <span>{gt("Side question")}</span>
          {sideQuestionShortcutLabel ? <Kbd>{sideQuestionShortcutLabel}</Kbd> : null}
        </Button>
      </div>
    ) : (
      <div
        ref={toolbarRef}
        className="fixed z-50 max-w-[calc(100vw-1rem)]"
        style={{ left: selection.position.x, top: selection.position.y }}
        onPointerDown={(event) => event.preventDefault()}
        onKeyDown={handleToolbarKeyDown}
      >
        <Button
          type="button"
          size="xs"
          variant="glass"
          disabled={tooLong}
          aria-label={
            tooLong ? gt("Selection is too long to cite") : gt("Cite selection in composer")
          }
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          <span>
            {tooLong
              ? gt("Shorten selection")
              : gt("Cite", { $context: "verb, button that quotes the selected text" })}
          </span>
          {!tooLong ? <Kbd>{citeShortcutLabel}</Kbd> : null}
        </Button>
      </div>
    ),
    document.body,
  );
}
