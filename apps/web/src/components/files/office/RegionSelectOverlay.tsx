import { useRef, useState } from "react";

import {
  OfficeSelectionEditBar,
  type OfficeSelectionSubmitOptions,
} from "./OfficeSelectionEditBar";

export interface RegionMarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface NormalizedRegionBox {
  readonly normX: number;
  readonly normY: number;
  readonly normW: number;
  readonly normH: number;
}

/** Crops a normalized (0..1) region from a painted HTMLCanvasElement into a PNG Blob. */
export async function cropCanvasRegionToBlob(
  canvas: HTMLCanvasElement,
  box: NormalizedRegionBox,
): Promise<Blob | undefined> {
  if (canvas.width <= 0 || canvas.height <= 0) return undefined;
  const sx = Math.max(0, Math.round(box.normX * canvas.width));
  const sy = Math.max(0, Math.round(box.normY * canvas.height));
  const sw = Math.max(1, Math.min(canvas.width - sx, Math.round(box.normW * canvas.width)));
  const sh = Math.max(1, Math.min(canvas.height - sy, Math.round(box.normH * canvas.height)));
  const crop = document.createElement("canvas");
  crop.width = sw;
  crop.height = sh;
  const ctx = crop.getContext("2d");
  if (!ctx) return undefined;
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return (
    (await new Promise<Blob | null>((resolve) => crop.toBlob(resolve, "image/png"))) ?? undefined
  );
}

/**
 * Reusable Free Region Select overlay for visual documents (PPT, PDF).
 * Dragging draws a marquee over the page; releasing reveals the floating AI edit bar above it.
 */
export function RegionSelectOverlay(props: {
  readonly submitMode?: "stage" | "send";
  readonly onCapture: (input: {
    readonly box: NormalizedRegionBox;
    readonly imageBlob: Blob | undefined;
    readonly instruction: string;
    readonly sendImmediately: boolean;
  }) => Promise<void> | void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  const [marquee, setMarquee] = useState<RegionMarqueeRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const [containerSize, setContainerSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({ width: 0, height: 0 });

  const handleConfirm = async (instruction: string, options: OfficeSelectionSubmitOptions) => {
    const root = rootRef.current;
    if (!root || !marquee) return;
    const width = Math.max(1, root.clientWidth);
    const height = Math.max(1, root.clientHeight);
    const normX = Math.max(0, marquee.x / width);
    const normY = Math.max(0, marquee.y / height);
    const normW = Math.min(1 - normX, marquee.width / width);
    const normH = Math.min(1 - normY, marquee.height / height);
    const box: NormalizedRegionBox = { normX, normY, normW, normH };

    const canvas = root.parentElement?.querySelector("canvas") ?? null;
    let imageBlob: Blob | undefined;
    if (canvas) {
      try {
        imageBlob = await cropCanvasRegionToBlob(canvas, box);
      } catch {
        imageBlob = undefined;
      }
    }
    await props.onCapture({
      box,
      imageBlob,
      instruction,
      sendImmediately: options.sendImmediately,
    });
    setMarquee(null);
  };

  return (
    <div
      ref={rootRef}
      className="pointer-events-auto absolute inset-0 z-10 cursor-crosshair select-none bg-primary/[0.03]"
      onPointerDown={(event) => {
        if (event.button !== 0 || !rootRef.current) return;
        event.preventDefault();
        const rect = rootRef.current.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
        const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
        anchorRef.current = { x, y };
        setContainerSize({ width: rect.width, height: rect.height });
        setDragging(true);
        setMarquee({ x, y, width: 0, height: 0 });
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!anchorRef.current || !rootRef.current) return;
        const rect = rootRef.current.getBoundingClientRect();
        const cx = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
        const cy = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
        const anchor = anchorRef.current;
        setMarquee({
          x: Math.min(anchor.x, cx),
          y: Math.min(anchor.y, cy),
          width: Math.abs(cx - anchor.x),
          height: Math.abs(cy - anchor.y),
        });
      }}
      onPointerUp={(event) => {
        if (!anchorRef.current) return;
        anchorRef.current = null;
        setDragging(false);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        setMarquee((current) =>
          current && current.width >= 12 && current.height >= 12 ? current : null,
        );
      }}
    >
      {marquee ? (
        <>
          <div
            className="pointer-events-none absolute border-2 border-primary bg-primary/15"
            style={{
              left: marquee.x,
              top: marquee.y,
              width: marquee.width,
              height: marquee.height,
            }}
          />
          {!dragging && marquee.width >= 12 && marquee.height >= 12 ? (
            <OfficeSelectionEditBar
              selectionRect={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.width,
                height: marquee.height,
              }}
              viewportRect={{
                left: 0,
                top: 0,
                width: containerSize.width,
                height: containerSize.height,
              }}
              defaultExpanded
              submitMode={props.submitMode ?? "send"}
              onSubmit={handleConfirm}
              onDismiss={() => setMarquee(null)}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
