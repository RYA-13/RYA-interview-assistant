import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, events, type SavedAnswer } from "../bindings";
import { isTerminalPhase } from "../utils/answerState";
import { formatIpcError } from "../utils/error";
import { plainText, Rich } from "../utils/rich";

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
  const [copied, setCopied] = useState<string | null>(null);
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

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      // The text stays selectable when the clipboard is unavailable.
    }
  }

  return (
    <section data-testid="answer-history" aria-labelledby="answer-history-title">
      <h3 id="answer-history-title" className="mb-1 text-[17px] font-semibold">
        {t("answerHistory.title")}
      </h3>

      {!sessionId ? (
        <p className="text-muted">{t("answerHistory.selectSession")}</p>
      ) : current === null ? (
        <p role="status" className="text-muted">
          {t("answerHistory.loading")}
        </p>
      ) : current.error !== null ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-bad">{t("answerHistory.loadFailed", { message: current.error })}</p>
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            {t("answerHistory.retry")}
          </button>
        </div>
      ) : current.answers.length === 0 ? (
        <p className="text-muted">{t("answerHistory.empty")}</p>
      ) : (
        <ul>
          {current.answers.map((item) => (
            <li key={item.id} data-testid="answer-history-item" className="border-t border-line py-3 select-text">
              <p className="text-[13px] leading-5 text-muted">{item.question}</p>
              <p className="mt-1.5 text-base leading-7 whitespace-pre-wrap"><Rich text={item.text} /></p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-subtle">
                <span>{item.provider}</span>
                <span>
                  {item.first_token_ms == null
                    ? t("answerHistory.firstTokenUnknown")
                    : t("answerHistory.firstToken", { seconds: formatSeconds(item.first_token_ms) })}
                </span>
                <button type="button" className="btn btn-quiet ml-auto" onClick={() => void copy(item.id, plainText(item.text))}>
                  {t(copied === item.id ? "history.copied" : "history.copy")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
