import {
  BotAvatarShape,
  BotAvatarTone,
  DEFAULT_BOT_AVATAR,
  type BotAvatar as BotAvatarModel,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";

const TONE_PALETTE: Record<
  BotAvatarTone,
  { readonly fill: string; readonly ring: string; readonly eye: string }
> = {
  blue: {
    fill: "fill-blue-500 dark:fill-blue-500",
    ring: "ring-blue-500/30",
    eye: "fill-white",
  },
  emerald: {
    fill: "fill-emerald-500 dark:fill-emerald-500",
    ring: "ring-emerald-500/30",
    eye: "fill-white",
  },
  amber: {
    fill: "fill-amber-500 dark:fill-amber-500",
    ring: "ring-amber-500/30",
    eye: "fill-white",
  },
  violet: {
    fill: "fill-violet-500 dark:fill-violet-500",
    ring: "ring-violet-500/30",
    eye: "fill-white",
  },
  rose: {
    fill: "fill-rose-500 dark:fill-rose-500",
    ring: "ring-rose-500/30",
    eye: "fill-white",
  },
  cyan: {
    fill: "fill-cyan-500 dark:fill-cyan-500",
    ring: "ring-cyan-500/30",
    eye: "fill-white",
  },
  orange: {
    fill: "fill-orange-500 dark:fill-orange-500",
    ring: "ring-orange-500/30",
    eye: "fill-white",
  },
  slate: {
    fill: "fill-slate-600 dark:fill-slate-500",
    ring: "ring-slate-500/30",
    eye: "fill-white",
  },
};

const SIZE_CLASSES = {
  xs: "size-5",
  sm: "size-7",
  md: "size-9",
  lg: "size-12",
  xl: "size-16",
} as const;

const DOT_SIZE_CLASSES = {
  xs: "size-1.5 -right-0.5 -bottom-0.5",
  sm: "size-2 right-0 bottom-0",
  md: "size-2.5 right-0 bottom-0",
  lg: "size-3 right-0.5 bottom-0.5",
  xl: "size-3.5 right-1 bottom-1",
} as const;

export type BotAvatarSize = keyof typeof SIZE_CLASSES;
export type BotAvatarStatusDot = "attention" | "running" | "unread" | "paused" | null;

function AvatarShapePath({
  shape,
  className,
}: {
  readonly shape: BotAvatarShape;
  readonly className: string;
}) {
  switch (shape) {
    case "circle":
      return <circle cx="20" cy="20" r="18" className={className} />;
    case "squircle":
      return <rect x="2.5" y="2.5" width="35" height="35" rx="11" className={className} />;
    case "blob":
      return (
        <path
          d="M20 2.5C29.5 2.5 36.5 7 37.5 16.5C38.5 26 32.5 36.5 22.5 37.5C12.5 38.5 3.5 32 2.5 22C1.5 12 10.5 2.5 20 2.5Z"
          className={className}
        />
      );
    case "hex":
      return (
        <path
          d="M17.2 3.2C18.9 2.2 21.1 2.2 22.8 3.2L33.8 9.5C35.5 10.5 36.6 12.3 36.6 14.3V25.7C36.6 27.7 35.5 29.5 33.8 30.5L22.8 36.8C21.1 37.8 18.9 37.8 17.2 36.8L6.2 30.5C4.5 29.5 3.4 27.7 3.4 25.7V14.3C3.4 12.3 4.5 10.5 6.2 9.5L17.2 3.2Z"
          className={className}
        />
      );
  }
}

export function BotAvatar({
  avatar = DEFAULT_BOT_AVATAR,
  size = "md",
  statusDot = null,
  dimmed = false,
  className,
}: {
  readonly avatar?: BotAvatarModel | null | undefined;
  readonly size?: BotAvatarSize;
  readonly statusDot?: BotAvatarStatusDot;
  readonly dimmed?: boolean;
  readonly className?: string;
}) {
  const resolved = avatar ?? DEFAULT_BOT_AVATAR;
  const palette = TONE_PALETTE[resolved.tone] ?? TONE_PALETTE.blue;

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none",
        SIZE_CLASSES[size],
        dimmed && "opacity-55 grayscale",
        className,
      )}
      aria-hidden
    >
      <svg viewBox="0 0 40 40" className="size-full overflow-visible">
        <AvatarShapePath shape={resolved.shape} className={palette.fill} />
        {/* Minimalist geometric eyes — crisp at every size, inspired by GrokBot/Dots */}
        <circle cx="14.5" cy="18.5" r="2.5" className={palette.eye} />
        <circle cx="25.5" cy="18.5" r="2.5" className={palette.eye} />
        <path
          d="M16 25.2C17.3 26.5 22.7 26.5 24 25.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          className="text-white/90"
        />
      </svg>
      {statusDot !== null ? (
        <span
          className={cn(
            "absolute rounded-full ring-2 ring-background",
            DOT_SIZE_CLASSES[size],
            statusDot === "attention" && "bg-warning",
            statusDot === "running" && "bg-success",
            statusDot === "unread" && "bg-info",
            statusDot === "paused" && "bg-muted-foreground/60",
          )}
        />
      ) : null}
    </span>
  );
}

const TONE_SWATCH_CLASSES: Record<BotAvatarTone, string> = {
  blue: "bg-blue-500",
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  violet: "bg-violet-500",
  rose: "bg-rose-500",
  cyan: "bg-cyan-500",
  orange: "bg-orange-500",
  slate: "bg-slate-600 dark:bg-slate-500",
};

export function BotAvatarPicker({
  value,
  onChange,
}: {
  readonly value: BotAvatarModel;
  readonly onChange: (next: BotAvatarModel) => void;
}) {
  const gt = useGT();
  const shapeLabel = (shape: BotAvatarShape): string => {
    switch (shape) {
      case "circle":
        return gt("Circle");
      case "squircle":
        return gt("Squircle");
      case "blob":
        return gt("Organic");
      case "hex":
        return gt("Hex");
    }
  };
  const toneLabel = (tone: BotAvatarTone): string => {
    switch (tone) {
      case "blue":
        return gt("Blue");
      case "emerald":
        return gt("Emerald");
      case "amber":
        return gt("Amber");
      case "violet":
        return gt("Violet");
      case "rose":
        return gt("Rose");
      case "cyan":
        return gt("Cyan");
      case "orange":
        return gt("Orange");
      case "slate":
        return gt("Slate");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-4">
      <BotAvatar avatar={value} size="lg" />
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="radiogroup"
          aria-label={gt("Avatar shape")}
        >
          {BotAvatarShape.literals.map((shape) => {
            const active = value.shape === shape;
            return (
              <button
                key={shape}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={shapeLabel(shape)}
                onClick={() => onChange({ ...value, shape })}
                className={cn(
                  "inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "border-foreground/50 bg-accent text-foreground"
                    : "border-border/60 bg-background hover:bg-muted/60",
                )}
              >
                <BotAvatar avatar={{ shape, tone: value.tone }} size="xs" />
              </button>
            );
          })}
        </div>
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="radiogroup"
          aria-label={gt("Avatar color")}
        >
          {BotAvatarTone.literals.map((tone) => {
            const active = value.tone === tone;
            return (
              <button
                key={tone}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={toneLabel(tone)}
                onClick={() => onChange({ ...value, tone })}
                className={cn(
                  "inline-flex size-6 cursor-pointer items-center justify-center rounded-full border outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "border-foreground/64 bg-accent/50"
                    : "border-transparent hover:border-foreground/30",
                )}
              >
                <span className={cn("size-4 rounded-full", TONE_SWATCH_CLASSES[tone])} />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
