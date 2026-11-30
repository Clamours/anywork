import type { ProjectIconColor } from "@t3tools/contracts";
import { projectIconColorClassName } from "../projectIconColors";
import { cn } from "~/lib/utils";

const monogramSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function ProjectMonogram({
  text,
  color,
  className,
}: {
  readonly text: string;
  readonly color: ProjectIconColor;
  readonly className?: string | undefined;
}) {
  // Wrap the tile to avoid menu/button SVG margin trimming.
  return (
    <span
      aria-hidden="true"
      data-slot="project-monogram"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden font-sans select-none",
          projectIconColorClassName(color),
        )}
        style={{
          backgroundColor: "color-mix(in srgb, currentColor 9%, transparent)",
          // Match the outer corner arc of the 16x16 border rect (rx 4.25 + half stroke 0.375).
          borderRadius: "28.9%",
        }}
      >
        <rect
          x="0.375"
          y="0.375"
          width="15.25"
          height="15.25"
          rx="4.25"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="0.75"
        />
        <text
          x="8"
          y="10.75"
          textAnchor="middle"
          fill="currentColor"
          fillOpacity="0.82"
          className="font-sans"
          fontSize="7.5"
          fontWeight="600"
          textLength={Array.from(monogramSegmenter.segment(text)).length === 1 ? 5.5 : 10.5}
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}
