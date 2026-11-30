import { useEffect, useState } from "react";
import { EyeIcon, EyeOffIcon, XIcon } from "lucide-react";

import type { AddinStrings } from "../lib/i18n.ts";
import { OfficeTooltip } from "./OfficeTooltip.tsx";

export interface AddinConnectionSettings {
  readonly serverOrigin: string;
  readonly pairingToken: string;
}

export function ConnectionSettingsPanel({
  settings,
  errorMessage,
  diagnosticDetail,
  strings,
  onSave,
  onClose,
}: {
  readonly settings: AddinConnectionSettings;
  readonly errorMessage: string | null;
  readonly diagnosticDetail?: string | null;
  readonly strings: AddinStrings;
  readonly onSave: (next: AddinConnectionSettings) => void;
  readonly onClose: () => void;
}) {
  const [serverOrigin, setServerOrigin] = useState(settings.serverOrigin);
  const [pairingToken, setPairingToken] = useState(settings.pairingToken);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <form
      role="dialog"
      aria-label={strings.settingsTitle}
      onSubmit={(event) => {
        event.preventDefault();
        onSave({
          serverOrigin: serverOrigin.trim(),
          pairingToken: pairingToken.trim(),
        });
      }}
      className="absolute inset-0 z-30 flex flex-col bg-[var(--background)]"
    >
      <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <span className="text-[13px] font-medium text-[var(--foreground)]">
          {strings.settingsTitle}
        </span>
        <OfficeTooltip label={strings.close} side="bottom">
          <button
            type="button"
            onClick={onClose}
            aria-label={strings.close}
            className="inline-flex size-[28px] cursor-pointer items-center justify-center rounded-[var(--control-radius)] text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--accent)] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </button>
        </OfficeTooltip>
      </div>

      <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 py-3.5">
        <p className="m-0 text-[12px] leading-[1.55] text-[var(--muted-foreground)]">
          {strings.settingsHint}
        </p>

        <div className="flex flex-col gap-3.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-3.5">
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-[var(--foreground)]">
              {strings.settingsOriginLabel}
            </span>
            <input
              type="url"
              value={serverOrigin}
              onChange={(event) => setServerOrigin(event.target.value)}
              placeholder="https://my-host.ts.net"
              className="h-[34px] w-full rounded-[var(--control-radius)] border border-[var(--input)] bg-[var(--background)] px-2.5 text-[12.5px] text-[var(--foreground)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--placeholder)] focus:border-[var(--ring)] focus:ring-2 focus:ring-[var(--ring)]/20 dark:bg-[var(--input)]/25"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-[var(--foreground)]">
              {strings.settingsTokenLabel}
            </span>
            <div className="relative flex items-center">
              <input
                type={showToken ? "text" : "password"}
                value={pairingToken}
                onChange={(event) => setPairingToken(event.target.value)}
                placeholder={strings.settingsTokenPlaceholder}
                className="h-[34px] w-full rounded-[var(--control-radius)] border border-[var(--input)] bg-[var(--background)] pr-8 pl-2.5 text-[12.5px] text-[var(--foreground)] outline-none transition-[border-color,box-shadow] placeholder:text-[var(--placeholder)] focus:border-[var(--ring)] focus:ring-2 focus:ring-[var(--ring)]/20 dark:bg-[var(--input)]/25"
              />
              <OfficeTooltip
                label={showToken ? strings.hideToken : strings.showToken}
                className="absolute right-1 inline-flex"
              >
                <button
                  type="button"
                  onClick={() => setShowToken((prev) => !prev)}
                  aria-label={showToken ? strings.hideToken : strings.showToken}
                  aria-pressed={showToken}
                  className="inline-flex size-[26px] cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] outline-none transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
                >
                  {showToken ? (
                    <EyeOffIcon aria-hidden="true" className="size-3.5" />
                  ) : (
                    <EyeIcon aria-hidden="true" className="size-3.5" />
                  )}
                </button>
              </OfficeTooltip>
            </div>
          </label>
        </div>

        {errorMessage && (
          <p className="m-0 rounded-[var(--control-radius)] border border-[var(--destructive)]/28 bg-[var(--destructive-surface)] px-3 py-2 text-[11.5px] leading-[1.45] text-[var(--destructive-foreground)]">
            {errorMessage}
          </p>
        )}

        {!errorMessage && diagnosticDetail && (
          <p className="m-0 rounded-[var(--control-radius)] border border-[var(--border)] bg-[var(--muted)] px-3 py-2 text-[11px] leading-[1.45] text-[var(--muted-foreground)]">
            {diagnosticDetail}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-3.5 py-2.5">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-[30px] cursor-pointer items-center justify-center rounded-[var(--control-radius)] px-3 text-[12px] font-medium text-[var(--muted-foreground)] outline-none transition-all hover:bg-[var(--accent)] hover:text-[var(--foreground)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
        >
          {strings.close}
        </button>
        <button
          type="submit"
          className="inline-flex h-[30px] cursor-pointer items-center justify-center rounded-[var(--control-radius)] bg-[var(--primary)] px-3.5 text-[12px] font-medium text-[var(--primary-foreground)] outline-none transition-all hover:bg-[var(--primary-hover)] active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
        >
          {strings.saveAndConnect}
        </button>
      </div>
    </form>
  );
}
