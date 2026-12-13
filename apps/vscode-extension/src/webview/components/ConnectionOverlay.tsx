import { AlertCircleIcon, KeyRoundIcon, PlugIcon, TerminalIcon, XIcon } from "lucide-react";
import { useState } from "react";

import type { ConnectionStatus } from "../../shared/protocol.ts";
import type { VscodeStrings } from "../i18n.ts";
import { AnyWorkLogo } from "./ProviderIcon.tsx";

export function ConnectionOverlay({
  connectionStatus,
  configuredServerOrigin,
  discoveredOrigin,
  hasStoredToken,
  errorMessage,
  closable,
  strings,
  onSaveConnection,
  onPairWithLocalCli,
  onClose,
}: {
  readonly connectionStatus: ConnectionStatus;
  readonly configuredServerOrigin: string;
  readonly discoveredOrigin: string | null;
  readonly hasStoredToken: boolean;
  readonly errorMessage: string | null;
  readonly closable: boolean;
  readonly strings: VscodeStrings;
  readonly onSaveConnection: (input: {
    readonly serverOrigin?: string;
    readonly credential?: string;
    readonly clearToken?: boolean;
  }) => void;
  readonly onPairWithLocalCli: () => void;
  readonly onClose: () => void;
}) {
  const [originEdit, setOriginEdit] = useState<{
    readonly baseOrigin: string;
    readonly value: string;
  } | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);

  const originDraft =
    originEdit !== null && originEdit.baseOrigin === configuredServerOrigin
      ? originEdit.value
      : configuredServerOrigin;

  const setOriginDraft = (value: string) => {
    setOriginEdit({ baseOrigin: configuredServerOrigin, value });
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedOrigin = originDraft.trim();
    const originChanged = trimmedOrigin !== configuredServerOrigin.trim();
    const trimmedToken = tokenDraft.trim();
    onSaveConnection({
      ...(originChanged ? { serverOrigin: trimmedOrigin } : {}),
      ...(trimmedToken.length > 0 ? { credential: trimmedToken } : {}),
    });
    setOriginEdit(null);
    setTokenDraft("");
  };

  return (
    <div className="absolute inset-0 z-40 flex flex-col overflow-y-auto bg-[var(--background)] px-4 py-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <AnyWorkLogo className="size-4 text-[var(--foreground)]" />
          <span className="text-[13px] font-semibold text-[var(--foreground)]">
            {strings.connectHeading}
          </span>
        </div>
        {closable && (
          <button
            type="button"
            onClick={onClose}
            aria-label={strings.close}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <XIcon aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>

      <p className="mb-3 text-[12px] leading-relaxed text-[var(--muted-foreground)]">
        {strings.connectSubheading}
      </p>

      {errorMessage && (
        <div className="mb-3 flex items-start gap-2 rounded-[8px] border border-[var(--destructive)]/35 bg-[var(--destructive-surface)] px-3 py-2 text-[12px] text-[var(--foreground)]">
          <AlertCircleIcon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-[var(--destructive)]"
          />
          <span className="break-words">{errorMessage}</span>
        </div>
      )}

      {discoveredOrigin && (
        <div className="mb-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="min-w-0 truncate font-medium text-[var(--foreground)]">
              {strings.detectedLocalServer}
            </span>
            {originDraft.trim().length > 0 ? (
              <button
                type="button"
                onClick={() => setOriginDraft("")}
                className="shrink-0 cursor-pointer text-[11px] text-[var(--foreground)] underline hover:opacity-80"
              >
                {strings.useAutoDiscovery}
              </button>
            ) : (
              <span className="shrink-0 rounded-[4px] bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                {strings.autoDiscoveryActive}
              </span>
            )}
          </div>
          <div className="mt-1 break-all font-mono text-[11px] text-[var(--muted-foreground)]">
            {discoveredOrigin}
          </div>
          {connectionStatus === "auth_required" && (
            <button
              type="button"
              disabled={pairingBusy}
              onClick={() => {
                setPairingBusy(true);
                onPairWithLocalCli();
                setTimeout(() => setPairingBusy(false), 3000);
              }}
              className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[7px] bg-[var(--primary)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] disabled:opacity-60"
            >
              <TerminalIcon aria-hidden="true" className="size-3.5" />
              <span>{strings.pairWithLocalCli}</span>
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        <label className="block space-y-1">
          <span className="text-[11.5px] font-medium text-[var(--foreground)]">
            {strings.serverUrlLabel}
          </span>
          <input
            type="text"
            value={originDraft}
            onChange={(event) => setOriginDraft(event.target.value)}
            placeholder={
              discoveredOrigin
                ? strings.autoDiscoverPlaceholder(discoveredOrigin)
                : strings.serverUrlPlaceholder
            }
            className="w-full rounded-[7px] border border-[var(--input-border)] bg-[var(--surface-raised)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--foreground)] outline-none focus:border-[var(--ring)]"
          />
        </label>

        <label className="block space-y-1">
          <span className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--foreground)]">
            <KeyRoundIcon aria-hidden="true" className="size-3 text-[var(--muted-foreground)]" />
            <span>{strings.pairingTokenLabel}</span>
          </span>
          <input
            type="password"
            value={tokenDraft}
            onChange={(event) => setTokenDraft(event.target.value)}
            placeholder={strings.pairingTokenPlaceholder}
            className="w-full rounded-[7px] border border-[var(--input-border)] bg-[var(--surface-raised)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--foreground)] outline-none focus:border-[var(--ring)]"
          />
        </label>

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] bg-[var(--primary)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
          >
            <PlugIcon aria-hidden="true" className="size-3.5" />
            <span>{strings.saveAndConnect}</span>
          </button>
          {hasStoredToken && (
            <button
              type="button"
              onClick={() => onSaveConnection({ clearToken: true })}
              className="cursor-pointer rounded-[7px] border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-[12px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {strings.clearToken}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
