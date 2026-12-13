import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";

import { commands, events, type SavedAnswer } from "../bindings";
import { isTerminalPhase } from "../utils/answerState";
import { formatIpcError } from "../utils/error";

interface AnswerHistoryProps {
  sessionId: string | null;
}

type Loaded =
  | { sessionId: string; answers: SavedAnswer[]; error: null }
  | { sessionId: string; answers: null; error: string };

function formatSeconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

/** Saved answers for the session selected in the history list. */
export function AnswerHistory({ sessionId }: AnswerHistoryProps) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latestRequest = useRef(0);
  const sessionRef = useRef<string | null>(sessionId);

  useEffect(() => {
    sessionRef.current = sessionId;
  }, [sessionId]);

  // Only the newest request may write; switching sessions or reloading supersedes older ones.
  const load = useCallback((id: string) => {
    const request = ++latestRequest.current;
    commands
      .listSessionAnswers(id)
      .then((answers) => {
        if (latestRequest.current === request) setLoaded({ sessionId: id, answers, error: null });
      })
      .catch((err: unknown) => {
        if (latestRequest.current === request) {
          setLoaded({ sessionId: id, answers: null, error: formatIpcError(err) });
        }
      });
  }, []);

  useEffect(() => {
    if (sessionId) load(sessionId);
    else latestRequest.current += 1;
  }, [sessionId, attempt, load]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    events.answerStateEvent
      .listen((event) => {
        const next = event.payload;
        if (active && next.session_id === sessionRef.current && isTerminalPhase(next.phase)) {
          load(next.session_id);
        }
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {
        // Event bridge is unavailable in isolated environments.
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [load]);

  // Results belong to the session they were loaded for; never show another session's answers.
  const current = loaded && loaded.sessionId === sessionId ? loaded : null;

  return (
    <section
      data-testid="answer-history"
      aria-labelledby="answer-history-title"
      className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4"
    >
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-indigo-300" />
        <h3 id="answer-history-title" className="text-sm font-semibold text-white">
          {t("answerHistory.title")}
        </h3>
      </div>

      {!sessionId ? (
        <p className="text-xs text-slate-400">{t("answerHistory.selectSession")}</p>
      ) : current === null ? (
        <p role="status" className="text-xs text-slate-400">
          {t("answerHistory.loading")}
        </p>
      ) : current.error !== null ? (
        <div role="alert" className="space-y-2 text-xs text-rose-200">
          <p>{t("answerHistory.loadFailed", { message: current.error })}</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
          >
            {t("answerHistory.retry")}
          </button>
        </div>
      ) : current.answers.length === 0 ? (
        <p className="text-xs text-slate-400">{t("answerHistory.empty")}</p>
      ) : (
        <ul className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
          {current.answers.map((item) => (
            <li
              key={item.id}
              data-testid="answer-history-item"
              className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 text-xs"
            >
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  {t("answerHistory.question")}
                </div>
                <p className="leading-relaxed text-slate-300">{item.question}</p>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  {t("answerHistory.answer")}
                </div>
                <p className="whitespace-pre-wrap leading-relaxed text-slate-100">{item.text}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-medium text-slate-300">
                  {item.provider}
                </span>
                <span>
                  {item.first_token_ms == null
                    ? t("answerHistory.firstTokenUnknown")
                    : t("answerHistory.firstToken", { seconds: formatSeconds(item.first_token_ms) })}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
