import { CheckIcon, ShieldAlertIcon, XIcon } from "lucide-react";

import type { OfficeApprovalPrompt } from "../hosts/OfficeHostAdapter.ts";
import type { AddinStrings } from "../lib/i18n.ts";

export function ApprovalCard({
  prompt,
  strings,
  onApprove,
  onReject,
}: {
  readonly prompt: OfficeApprovalPrompt;
  readonly strings: AddinStrings;
  readonly onApprove: () => void;
  readonly onReject: () => void;
}) {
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
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[12.5px] font-medium text-[var(--foreground)]">
              {prompt.summary}
            </span>
            <span className="shrink-0 rounded-[6px] border border-[var(--border)] bg-[var(--background)]/80 px-1.5 py-0.5 font-mono tabular-nums text-[10.5px] font-medium text-[var(--foreground)]">
              {prompt.target}
            </span>
          </div>

          {(prompt.reason || prompt.affectedCells !== undefined) && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] leading-[1.45] text-[var(--muted-foreground)]">
              <span>{prompt.reason}</span>
              {prompt.affectedCells !== undefined && (
                <span className="tabular-nums text-[11px]">
                  · {strings.affectedCells(prompt.affectedCells)}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {prompt.previewRows && prompt.previewRows.length > 0 && (
        <div className="overflow-hidden rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--card)] text-[11px]">
          <div className="grid grid-cols-[minmax(44px,auto)_1fr_1fr] gap-x-3 border-b border-[var(--border-subtle)] bg-[var(--muted)]/75 px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--muted-foreground)]">
            <span>{strings.approvalPreviewLabel}</span>
            <span>{strings.approvalBefore}</span>
            <span>{strings.approvalAfter}</span>
          </div>
          {prompt.previewRows.map((row) => (
            <div
              key={row.label}
              className="grid grid-cols-[minmax(44px,auto)_1fr_1fr] gap-x-3 border-b border-[var(--border-subtle)] px-2.5 py-1.5 tabular-nums last:border-b-0"
            >
              <span className="font-mono text-[var(--muted-foreground)]">{row.label}</span>
              <span className="truncate text-[var(--destructive)] line-through opacity-85">
                {row.before}
              </span>
              <span className="truncate text-[var(--success)]">{row.after}</span>
            </div>
          ))}
        </div>
      )}

      {prompt.codePreview && (
        <pre className="m-0 max-h-40 overflow-auto rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap break-words text-[var(--foreground)]">
          {prompt.codePreview}
        </pre>
      )}

      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={onReject}
          className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-[var(--input)] bg-[var(--popover)] px-2.5 text-[11.5px] font-medium text-[var(--foreground)] outline-none transition-all hover:bg-[var(--accent)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
        >
          <XIcon aria-hidden="true" className="size-3" />
          <span>{strings.reject}</span>
        </button>
        <button
          type="button"
          onClick={onApprove}
          className="inline-flex h-[28px] cursor-pointer items-center gap-1 rounded-[var(--control-radius)] bg-[var(--primary)] px-3 text-[11.5px] font-medium text-[var(--primary-foreground)] outline-none transition-all hover:bg-[var(--primary-hover)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
        >
          <CheckIcon aria-hidden="true" className="size-3" />
          <span>{strings.approve}</span>
        </button>
      </div>
    </div>
  );
}
