import { PlugIcon, TerminalIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";

interface ConnectorIconProps {
  readonly iconUrl?: string | undefined;
  readonly darkIconUrl?: string | undefined;
  readonly transportKind?: "http" | "stdio" | undefined;
  readonly size?: "sm" | "md" | undefined;
}

function isSafeHttpsIconUrl(url: string | undefined): url is string {
  return typeof url === "string" && url.startsWith("https://");
}

export function ConnectorIcon({
  iconUrl,
  darkIconUrl,
  transportKind = "http",
  size = "md",
}: ConnectorIconProps) {
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

  const markFailed = (url: string) => {
    setFailedUrls((current) => {
      if (current.has(url)) return current;
      const next = new Set(current);
      next.add(url);
      return next;
    });
  };

  const lightSrc = isSafeHttpsIconUrl(iconUrl) && !failedUrls.has(iconUrl) ? iconUrl : undefined;
  const darkSrc =
    isSafeHttpsIconUrl(darkIconUrl) && !failedUrls.has(darkIconUrl) ? darkIconUrl : undefined;

  const tileClass =
    size === "sm"
      ? "flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/50 bg-card text-foreground/80"
      : "flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/50 bg-card text-foreground/80";
  const imageClass =
    size === "sm" ? "size-5 rounded-sm object-contain" : "size-6 rounded-md object-contain";
  const fallbackClass = size === "sm" ? "size-4" : "size-4.5";

  if (lightSrc && darkSrc && lightSrc !== darkSrc) {
    return (
      <span aria-hidden className={tileClass}>
        <img
          src={lightSrc}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={cn(imageClass, "dark:hidden")}
          onError={() => markFailed(lightSrc)}
        />
        <img
          src={darkSrc}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={cn("hidden dark:block", imageClass)}
          onError={() => markFailed(darkSrc)}
        />
      </span>
    );
  }

  const singleSrc = lightSrc ?? darkSrc;
  if (singleSrc) {
    return (
      <span aria-hidden className={tileClass}>
        <img
          src={singleSrc}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={imageClass}
          onError={() => markFailed(singleSrc)}
        />
      </span>
    );
  }

  return (
    <span aria-hidden className={tileClass}>
      {transportKind === "stdio" ? (
        <TerminalIcon className={fallbackClass} aria-hidden />
      ) : (
        <PlugIcon className={fallbackClass} aria-hidden />
      )}
    </span>
  );
}
