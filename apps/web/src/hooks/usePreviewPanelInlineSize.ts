import { useState } from "react";

import { type ResizableWidthHandlers, useResizableWidth } from "./useResizableWidth";
import { observeResize } from "../lib/observeResize";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";
const PREVIEW_PANEL_MIN_WIDTH = 360;
const PREVIEW_PANEL_MAX_WIDTH_FRACTION = 0.7;
const PREVIEW_PANEL_DEFAULT_WIDTH_FRACTION = 0.5;
/** Below this, the sibling chat column's composer overflows. */
const SIBLING_COLUMN_MIN_WIDTH = 360;

interface PreviewPanelLayoutBounds {
  readonly maxWidth: number;
  readonly defaultWidth: number;
}

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const explicitDefaultWidth = options.defaultWidth;
  const [bounds, setBounds] = useState<PreviewPanelLayoutBounds>(() => {
    const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
    const containerWidth =
      container && container.clientWidth > 0 ? container.clientWidth : undefined;
    return {
      maxWidth: getPreviewPanelMaxWidth(viewportWidth, containerWidth),
      defaultWidth: getPreviewPanelDefaultWidth(viewportWidth, containerWidth),
    };
  });
  const { width, handlers } = useResizableWidth({
    storageKey: options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: explicitDefaultWidth ?? bounds.defaultWidth,
    minWidth: PREVIEW_PANEL_MIN_WIDTH,
    maxWidth: bounds.maxWidth,
    edge: "left",
  });
  const observeRow = (host: HTMLElement) => {
    const row = container ?? (enabled ? host.parentElement : null) ?? null;
    // Ref callbacks run before paint, so the width is sized and clamped without
    // a layout flash on mount. Unchanged bounds skip re-rendering the owner.
    const measure = () => {
      const viewportWidth = window.innerWidth;
      const containerWidth = row?.clientWidth;
      const nextMaxWidth = getPreviewPanelMaxWidth(viewportWidth, containerWidth);
      const nextDefaultWidth =
        explicitDefaultWidth === undefined
          ? getPreviewPanelDefaultWidth(viewportWidth, containerWidth)
          : undefined;
      setBounds((current) => {
        const resolvedDefaultWidth = nextDefaultWidth ?? current.defaultWidth;
        if (current.maxWidth === nextMaxWidth && current.defaultWidth === resolvedDefaultWidth) {
          return current;
        }
        return { maxWidth: nextMaxWidth, defaultWidth: resolvedDefaultWidth };
      });
    };
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("resize", onResize);
    const stopObserving = row ? observeResize(row, measure) : undefined;
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { width, handlers, observeRow };
}

function getPreviewPanelDefaultWidth(viewportWidth: number, containerWidth?: number): number {
  const basisWidth =
    containerWidth !== undefined && containerWidth > 0 ? containerWidth : viewportWidth;
  return Math.max(
    PREVIEW_PANEL_MIN_WIDTH,
    Math.floor(basisWidth * PREVIEW_PANEL_DEFAULT_WIDTH_FRACTION),
  );
}

function getPreviewPanelMaxWidth(viewportWidth: number, containerWidth?: number): number {
  const fractionCap = Math.floor(viewportWidth * PREVIEW_PANEL_MAX_WIDTH_FRACTION);
  const containerCap =
    containerWidth === undefined ? Infinity : Math.floor(containerWidth) - SIBLING_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return Math.max(PREVIEW_PANEL_MIN_WIDTH, Math.min(fractionCap, containerCap));
}
