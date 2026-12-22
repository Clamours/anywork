import {
  type ConnectionTarget,
  connectionRouteId,
  connectionRouteLabelText,
  connectionRoutes,
} from "@t3tools/client-runtime/connection";
import type { DesktopSshEnvironmentTarget, EnvironmentMachineKind } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { msg, useGT } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { m, type MessageResolver } from "../../i18n/messages";

const T3_CONNECT_NAME = "AnyWork Connect";

export function formatDesktopSshTarget(target: DesktopSshEnvironmentTarget): string {
  const authority = target.username ? `${target.username}@${target.hostname}` : target.hostname;
  return target.port ? `${authority}:${target.port}` : authority;
}

export function environmentTransportLabel(
  environment: EnvironmentPresentation,
  activeTarget: ConnectionTarget | null = null,
  resolve: MessageResolver = m,
): string {
  const { entry } = environment;
  if (entry.target._tag === "PrimaryConnectionTarget") return resolve(msg("This machine"));
  const routes = connectionRoutes(entry);
  if (routes.length > 1) {
    const active =
      activeTarget === null
        ? undefined
        : routes.find(
            (route) => connectionRouteId(route.target) === connectionRouteId(activeTarget),
          );
    return active === undefined
      ? connectionRouteLabelText(routes[0]!, resolve)
      : resolve(msg("via {route}", { route: connectionRouteLabelText(active, resolve) }));
  }
  if (environment.relayManaged) return T3_CONNECT_NAME;
  if (isDesktopLocalConnectionTarget(entry.target)) return "WSL";
  if (
    entry.target._tag === "SshConnectionTarget" &&
    Option.isSome(entry.profile) &&
    entry.profile.value._tag === "SshConnectionProfile"
  ) {
    return `SSH ${formatDesktopSshTarget(entry.profile.value.target)}`;
  }
  return environment.displayUrl ?? resolve(msg("Remote link"));
}

export function EnvironmentRow({
  kind,
  label,
  badge,
  subtitle,
  subtitleActions,
  below,
  detail,
  dimmed = false,
  selected = false,
  onSelect,
  className,
  children,
}: {
  readonly kind: EnvironmentMachineKind;
  readonly label: string;
  readonly badge?: ReactNode;
  readonly subtitle: ReactNode;
  readonly subtitleActions?: ReactNode;
  readonly below?: ReactNode;
  readonly detail?: ReactNode;
  readonly dimmed?: boolean;
  readonly selected?: boolean;
  readonly onSelect?: () => void;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div
      data-selected={selected || undefined}
      className={cn(
        "relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 first:rounded-t-2xl last:rounded-b-2xl sm:px-4",
        onSelect && "transition-colors hover:bg-accent/25",
        selected &&
          "bg-accent/45 before:pointer-events-none before:absolute before:inset-y-2.5 before:start-0 before:w-0.5 before:rounded-full before:bg-foreground",
        className,
      )}
    >
      {onSelect ? (
        <button
          type="button"
          aria-pressed={selected}
          aria-label={gt("Manage {label}", { label })}
          onClick={onSelect}
          className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      ) : null}
      {/* Dim only identity so switched-off controls remain readable and distinct from disabled controls. */}
      <EnvironmentMachineIcon
        aria-hidden
        kind={kind}
        className={cn(
          "pointer-events-none relative size-4 text-muted-foreground",
          selected && "text-foreground",
          dimmed && "opacity-60",
        )}
      />
      <div className={cn("min-w-0", dimmed && "opacity-60")}>
        <div className="pointer-events-none relative flex min-w-0 items-center gap-1.5">
          <p className="truncate text-sm font-medium text-foreground">{label}</p>
          {badge}
        </div>
        <div className="relative flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span className="pointer-events-none min-w-0 truncate">{subtitle}</span>
          {subtitleActions ? (
            <span className="relative z-10 inline-flex shrink-0 items-center gap-1">
              {subtitleActions}
            </span>
          ) : null}
        </div>
        {below ? <div className="relative z-10">{below}</div> : null}
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1">{children}</div>
      {detail ? <div className="relative z-10 col-span-2 col-start-2 min-w-0">{detail}</div> : null}
    </div>
  );
}
