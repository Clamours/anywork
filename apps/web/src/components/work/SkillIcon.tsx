import { useAtomValue } from "@effect/atom-react";
import {
  resolveSkillIcon,
  type ResolvedSkillIconGraphic,
  type SkillIconInput,
  type SkillTilePalette,
} from "@t3tools/client-runtime/skill-icons";
import type { EnvironmentId } from "@t3tools/contracts";
import { BlocksIcon } from "lucide-react";
import { createElement, lazy, Suspense, useState } from "react";

import { cn } from "../../lib/utils";
import { skillIconUrlAtom } from "../../state/assets";

const LazyLucideSkillIcon = lazy(() =>
  import("../../lib/lucideIconByName").then(({ lucideIconByName }) => ({
    default: function LazyLucideSkillIcon(props: {
      readonly name: string;
      readonly className: string;
    }) {
      return createElement(lucideIconByName(props.name) ?? BlocksIcon, {
        className: props.className,
        "aria-hidden": true,
      });
    },
  })),
);

const SIZE_CLASSES = {
  sm: {
    tile: "size-8 rounded-lg",
    icon: "size-4",
    emoji: "text-base",
    monogram: "text-2xs",
  },
  md: {
    tile: "size-10 rounded-xl",
    icon: "size-5",
    emoji: "text-lg",
    monogram: "text-xs",
  },
  lg: {
    tile: "size-11 rounded-xl",
    icon: "size-5.5",
    emoji: "text-xl",
    monogram: "text-sm",
  },
} as const;

type SkillIconSize = keyof typeof SIZE_CLASSES;

function SkillIconGraphicContent({
  graphic,
  size,
}: {
  readonly graphic: ResolvedSkillIconGraphic;
  readonly size: SkillIconSize;
}) {
  const dims = SIZE_CLASSES[size];
  switch (graphic.kind) {
    case "emoji":
      return (
        <span aria-hidden className={cn("leading-none select-none", dims.emoji)}>
          {graphic.emoji}
        </span>
      );
    case "lucide":
      return (
        <Suspense fallback={<BlocksIcon className={dims.icon} aria-hidden />}>
          <LazyLucideSkillIcon name={graphic.name} className={dims.icon} />
        </Suspense>
      );
    case "monogram":
      return (
        <span aria-hidden className={cn("font-semibold tracking-tight select-none", dims.monogram)}>
          {graphic.letters}
        </span>
      );
  }
}

function SkillIconTile({
  palette,
  size,
  className,
  children,
}: {
  readonly palette: SkillTilePalette;
  readonly size: SkillIconSize;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}) {
  const dims = SIZE_CLASSES[size];
  return (
    <span
      aria-hidden
      data-slot="skill-icon"
      className={cn(
        "relative flex shrink-0 items-center justify-center select-none",
        dims.tile,
        className,
      )}
      style={{
        backgroundColor: palette.bg,
        color: palette.fg,
        border: `1px solid ${palette.border}`,
      }}
    >
      {children}
    </span>
  );
}

function SkillImageRenderer({
  src,
  fallback,
  size,
  className,
}: {
  readonly src: string | null;
  readonly fallback: ResolvedSkillIconGraphic;
  readonly size: SkillIconSize;
  readonly className?: string | undefined;
}) {
  const [status, setStatus] = useState<{
    readonly src: string;
    readonly state: "loaded" | "failed";
  } | null>(null);
  const currentState = src !== null && status?.src === src ? status.state : "loading";
  const showImage = src !== null && currentState === "loaded";
  const dims = SIZE_CLASSES[size];

  if (showImage) {
    return (
      <span
        aria-hidden
        data-slot="skill-icon"
        className={cn(
          // Soft light tile keeps colorful brand logos and monochrome dark SVGs crisp across themes.
          "relative flex shrink-0 items-center justify-center border border-border/60 bg-zinc-25/92 select-none",
          dims.tile,
          className,
        )}
      >
        <img
          src={src}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          className="size-full rounded-[inherit] object-contain p-1.5"
          onLoad={() => setStatus({ src, state: "loaded" })}
          onError={() => setStatus({ src, state: "failed" })}
        />
      </span>
    );
  }

  return (
    <SkillIconTile palette={fallback.palette} size={size} className={className}>
      <SkillIconGraphicContent graphic={fallback} size={size} />
      {src !== null && currentState !== "failed" ? (
        <img
          src={src}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          className="invisible absolute inset-0 size-full rounded-[inherit] object-contain p-1.5"
          onLoad={() => setStatus({ src, state: "loaded" })}
          onError={() => setStatus({ src, state: "failed" })}
        />
      ) : null}
    </SkillIconTile>
  );
}

function LocalSkillImageIcon({
  environmentId,
  skillPath,
  iconPath,
  fallback,
  size,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly skillPath: string;
  readonly iconPath?: string | undefined;
  readonly fallback: ResolvedSkillIconGraphic;
  readonly size: SkillIconSize;
  readonly className?: string | undefined;
}) {
  const src = useAtomValue(skillIconUrlAtom({ environmentId, skillPath, iconPath }));
  return <SkillImageRenderer src={src} fallback={fallback} size={size} className={className} />;
}

export interface SkillIconProps {
  readonly skill: SkillIconInput;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly size?: SkillIconSize;
  readonly className?: string | undefined;
}

export function SkillIcon({ skill, environmentId, size = "md", className }: SkillIconProps) {
  const resolved = resolveSkillIcon(skill);

  if (resolved.kind === "image") {
    if (resolved.source === "local" && environmentId && resolved.skillPath) {
      return (
        <LocalSkillImageIcon
          environmentId={environmentId}
          skillPath={resolved.skillPath}
          iconPath={resolved.iconPath}
          fallback={resolved.fallback}
          size={size}
          className={className}
        />
      );
    }
    if (resolved.source === "remote" && resolved.iconUrl) {
      return (
        <SkillImageRenderer
          src={resolved.iconUrl}
          fallback={resolved.fallback}
          size={size}
          className={className}
        />
      );
    }
    return (
      <SkillIconTile palette={resolved.fallback.palette} size={size} className={className}>
        <SkillIconGraphicContent graphic={resolved.fallback} size={size} />
      </SkillIconTile>
    );
  }

  return (
    <SkillIconTile palette={resolved.palette} size={size} className={className}>
      <SkillIconGraphicContent graphic={resolved} size={size} />
    </SkillIconTile>
  );
}
