import type { ProviderApprovalDecision, RuntimeRequestId } from "@t3tools/contracts";
import { HelpCircleIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import type { PendingApprovalView, PendingQuestionView } from "../../shared/protocol.ts";
import { hasValidQuestionAnswers } from "../composer.logic.ts";
import type { VscodeStrings } from "../i18n.ts";

export function ApprovalPromptCard({
  approval,
  question,
  strings,
  onRespondApproval,
  onRespondUserInput,
}: {
  readonly approval: PendingApprovalView | null;
  readonly question: PendingQuestionView | null;
  readonly strings: VscodeStrings;
  readonly onRespondApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => void;
  readonly onRespondUserInput: (
    requestId: RuntimeRequestId,
    answers: Record<string, string | ReadonlyArray<string>>,
  ) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string | ReadonlyArray<string>>>({});

  if (approval) {
    return (
      <div className="mx-3 mb-2 rounded-[10px] border border-[var(--warning)]/40 bg-[var(--warning-surface)] px-3 py-2.5">
        <div className="flex items-start gap-2">
          <ShieldAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-[var(--warning)]"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-semibold text-[var(--foreground)]">
              {approval.appName
                ? `${approval.appName}: ${strings.approvalRequired}`
                : strings.approvalRequired}
            </div>
            <div className="mt-0.5 break-words font-mono text-[11.5px] text-[var(--foreground)]/90">
              {approval.prompt}
            </div>
            {approval.reason && (
              <div className="mt-1 text-[11.5px] text-[var(--muted-foreground)]">
                {approval.reason}
              </div>
            )}
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {approval.options.map((opt) => {
                const cls =
                  opt.decision === "accept"
                    ? "bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
                    : opt.decision === "decline" || opt.decision === "cancel"
                      ? "border border-[var(--destructive)]/40 bg-transparent text-[var(--destructive)] hover:bg-[var(--destructive-surface)]"
                      : "border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--foreground)] hover:bg-[var(--accent)]";
                return (
                  <button
                    key={opt.decision}
                    type="button"
                    onClick={() => onRespondApproval(approval.requestId, opt.decision)}
                    className={`cursor-pointer rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${cls}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (question) {
    const canSubmit = hasValidQuestionAnswers(question.questions, answers);
    const handleOptionClick = (qId: string, value: string, multiSelect: boolean) => {
      setAnswers((prev) => {
        if (!multiSelect) {
          return { ...prev, [qId]: value };
        }
        const existing = Array.isArray(prev[qId]) ? prev[qId] : [];
        const has = existing.includes(value);
        return {
          ...prev,
          [qId]: has ? existing.filter((v) => v !== value) : [...existing, value],
        };
      });
    };

    return (
      <div className="mx-3 mb-2 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-2.5">
        <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--foreground)]">
          <HelpCircleIcon aria-hidden="true" className="size-3.5 text-[var(--muted-foreground)]" />
          <span>{strings.questionRequired}</span>
        </div>
        <div className="space-y-3">
          {question.questions.map((q) => {
            const currentVal = answers[q.id];
            const selectedList = Array.isArray(currentVal)
              ? currentVal
              : typeof currentVal === "string" && currentVal
                ? [currentVal]
                : [];
            return (
              <div key={q.id} className="space-y-1.5">
                <div className="text-[12px] font-medium text-[var(--foreground)]">{q.question}</div>
                {q.options.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {q.options.map((opt) => {
                      const val = opt.value ?? opt.label;
                      const active = selectedList.includes(val);
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => handleOptionClick(q.id, val, Boolean(q.multiSelect))}
                          className={`cursor-pointer rounded-[6px] border px-2.5 py-1 text-left text-[11.5px] transition-colors ${
                            active
                              ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                              : "border-[var(--border)] bg-[var(--surface-raised)] text-[var(--foreground)] hover:bg-[var(--accent)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}
                {(q.allowCustomAnswer !== false || q.options.length === 0) && (
                  <input
                    type="text"
                    value={typeof currentVal === "string" ? currentVal : ""}
                    onChange={(event) =>
                      setAnswers((prev) => ({ ...prev, [q.id]: event.target.value }))
                    }
                    placeholder={strings.typeAnswerPlaceholder}
                    className="w-full rounded-[6px] border border-[var(--input-border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[12px] text-[var(--foreground)] outline-none focus:border-[var(--ring)]"
                  />
                )}
              </div>
            );
          })}
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => onRespondUserInput(question.requestId, answers)}
              className="cursor-pointer rounded-[6px] bg-[var(--primary)] px-3 py-1 text-[11.5px] font-medium text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:bg-[var(--secondary)] disabled:text-[var(--muted-foreground)]"
            >
              {strings.submitAnswer}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
