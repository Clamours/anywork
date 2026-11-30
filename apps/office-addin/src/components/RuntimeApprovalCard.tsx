import type { ProviderApprovalDecision, ProviderApprovalOption } from "@t3tools/contracts";
import { CheckIcon, ShieldAlertIcon, XIcon } from "lucide-react";

import type { OfficeRuntimeApprovalRequest } from "../hosts/officeBridge.ts";
import type { AddinStrings } from "../lib/i18n.ts";

function sortOptionsForDisplay(
  options: ReadonlyArray<ProviderApprovalOption>,
): Array<ProviderApprovalOption> {
  const rank = (decision: ProviderApprovalDecision): number => {
    switch (decision) {
      case "decline":
        return 0;
      case "acceptForSession":
        return 1;
      case "acceptAlways":
        return 2;
      case "accept":
        return 3;
      case "cancel":
        return 4;
    }
  };
  return [...options]
    .filter((option) => option.decision !== "cancel")
    .sort((a, b) => rank(a.decision) - rank(b.decision));
}

export function RuntimeApprovalCard({
  request,
  strings,
  onRespond,
}: {
  readonly request: OfficeRuntimeApprovalRequest;
  readonly strings: AddinStrings;
  readonly onRespond: (decision: ProviderApprovalDecision) => void;
}) {
  const options = sortOptionsForDisplay(request.options);

  return (
    <div
      role="alertdialog"
      aria-label={strings.approvalTitle}
      className="mb-2 flex flex-col gap-2.5 rounded-[14px] border border-[var(--warning)]/28 bg-[var(--warning-surface)] px-3.5 py-3 shadow-[var(--shadow-composer)]"
    >
      <div className="flex items-start gap-2">
        <ShieldAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-[var(--warning)]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--foreground)]">
            <span>{strings.approvalTitle}</span>
            {request.appName && (
              <span className="rounded-[6px] border border-[var(--border)] bg-[var(--background)]/80 px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--muted-foreground)]">
                {request.appName}
              </span>
            )}
          </div>
          <p className="mt-1 mb-0 break-words text-[12px] leading-[1.5] text-[var(--foreground)]">
            {request.prompt}
          </p>
          {request.reason && (
            <p className="mt-0.5 mb-0 text-[11px] text-[var(--muted-foreground)]">
              {request.reason}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {options.map((option) => {
          const isPrimary = option.decision === "accept";
          const isDecline = option.decision === "decline";
          return (
            <button
              key={option.decision}
              type="button"
              onClick={() => onRespond(option.decision)}
              className={
                isPrimary
                  ? "inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[var(--control-radius)] bg-[var(--primary)] px-3 text-[11.5px] font-medium text-[var(--primary-foreground)] outline-none transition-all hover:bg-[var(--primary-hover)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
                  : "inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-[var(--input)] bg-[var(--popover)] px-2.5 text-[11.5px] font-medium text-[var(--foreground)] outline-none transition-all hover:bg-[var(--accent)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
              }
            >
              {isPrimary && <CheckIcon aria-hidden="true" className="size-3" />}
              {isDecline && <XIcon aria-hidden="true" className="size-3" />}
              <span>
                {option.decision === "accept"
                  ? strings.approve
                  : option.decision === "decline"
                    ? strings.reject
                    : option.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
