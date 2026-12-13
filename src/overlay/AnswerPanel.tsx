import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Ban, Loader2, RotateCcw, Sparkles } from "lucide-react";

import type { AnswerState } from "../bindings";
import { isTerminalPhase } from "../utils/answerState";
import type { PendingAnswerAction } from "./useAnswerStream";

interface AnswerPanelProps {
  state: AnswerState | null;
  pending: PendingAnswerAction;
  commandError: string | null;
  shortcutLabel: string;
  onAnswer: () => void;
  onRetry: () => void;
  onCancel: () => void;
}

const PHASE_STYLES: Record<AnswerState["phase"], string> = {
  Idle: "bg-slate-800 text-slate-300 border-slate-600/50",
  Streaming: "bg-indigo-500/20 text-indigo-200 border-indigo-400/40",
  Complete: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Cancelled: "bg-amber-500/15 text-amber-200 border-amber-400/40",
  Failed: "bg-rose-500/15 text-rose-200 border-rose-500/40",
};

const buttonClass =
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";

export function AnswerPanel({
  state,
  pending,
  commandError,
  shortcutLabel,
  onAnswer,
  onRetry,
  onCancel,
}: AnswerPanelProps) {
  const { t } = useTranslation();
  const endRef = useRef<HTMLDivElement | null>(null);

  const phase = state?.phase ?? "Idle";
  const streaming = phase === "Streaming";
  const starting = pending === "start" && !streaming;
  const terminal = isTerminalPhase(phase);
  const hasText = (state?.text.length ?? 0) > 0;
  const canRetry = terminal && (state?.question.length ?? 0) > 0 && pending === null;
  const failureMessage = phase === "Failed" ? (state?.error ?? t("answer.unknownError")) : null;

  useEffect(() => {
    if (streaming) endRef.current?.scrollIntoView?.({ block: "end" });
  }, [streaming, state?.text]);

  return (
    <section
      data-testid="overlay-answer-panel"
      aria-label={t("answer.title")}
      className="flex min-h-0 flex-[3] flex-col gap-1.5 rounded-lg border border-slate-800/80 bg-slate-900/60 p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
          <span className="text-[11px] font-semibold text-slate-100">{t("answer.title")}</span>
          <span
            role="status"
            data-testid="overlay-answer-phase"
            className={`truncate rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${PHASE_STYLES[phase]}`}
          >
            {starting ? t("answer.starting") : t(`answer.phase.${phase}`)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {streaming ? (
            <button
              type="button"
              disabled={pending === "cancel"}
              onClick={onCancel}
              className={`${buttonClass} border-rose-500/40 text-rose-200 hover:bg-rose-500/15`}
            >
              <Ban className="h-3 w-3" />
              {t("answer.cancel")}
            </button>
          ) : (
            <>
              {terminal && (
                <button
                  type="button"
                  disabled={!canRetry}
                  onClick={onRetry}
                  title={t("answer.retryHint")}
                  className={`${buttonClass} border-slate-600 text-slate-200 hover:bg-slate-800`}
                >
                  <RotateCcw className="h-3 w-3" />
                  {t("answer.retry")}
                </button>
              )}
              <button
                type="button"
                disabled={pending !== null}
                onClick={onAnswer}
                className={`${buttonClass} border-indigo-400/50 bg-indigo-500/20 text-indigo-100 hover:bg-indigo-500/30`}
              >
                {starting ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                {terminal ? t("answer.answerNew") : t("answer.answer")}
                <kbd className="ml-0.5 font-mono text-[10px] text-indigo-200/80">{shortcutLabel}</kbd>
              </button>
            </>
          )}
        </div>
      </div>

      {state?.question ? (
        <p
          data-testid="overlay-answer-question"
          title={state.question}
          className="line-clamp-2 select-text text-[11px] italic leading-snug text-slate-400"
        >
          {state.question}
        </p>
      ) : null}

      {(streaming || starting) && (
        <div
          role="progressbar"
          aria-label={t("answer.progress")}
          aria-busy="true"
          className="h-1 w-full shrink-0 overflow-hidden rounded-full bg-slate-800"
        >
          <div className="h-full w-1/3 animate-pulse rounded-full bg-indigo-400" />
        </div>
      )}

      {hasText ? (
        <div
          data-testid="overlay-answer-text"
          aria-busy={streaming}
          className="min-h-0 flex-1 select-text overflow-y-auto whitespace-pre-wrap pr-1 text-xs leading-relaxed text-slate-100"
        >
          {state?.text}
          <div ref={endRef} />
        </div>
      ) : streaming ? (
        <p className="text-xs text-slate-400">{t("answer.waitingFirstToken")}</p>
      ) : phase === "Idle" && !commandError ? (
        <p className="text-xs leading-relaxed text-slate-400">
          {t("answer.idleHint", { shortcut: shortcutLabel })}
        </p>
      ) : null}

      {phase === "Cancelled" && (
        <p className="text-[11px] text-amber-200/90">{t("answer.cancelledNote")}</p>
      )}

      {failureMessage && (
        <div
          role="alert"
          data-testid="overlay-answer-error"
          className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200"
        >
          <span className="font-semibold">{t("answer.failedTitle")}:</span> {failureMessage}
        </div>
      )}

      {commandError && (
        <div
          role="alert"
          data-testid="overlay-answer-command-error"
          className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] text-rose-200"
        >
          <span className="font-semibold">{t("answer.commandFailed")}:</span> {commandError}
        </div>
      )}
    </section>
  );
}
