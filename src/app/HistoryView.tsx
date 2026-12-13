import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { commands, type SessionSummary_Serialize, type TranscriptTurn } from "../bindings";
import { formatIpcError } from "../utils/error";
import { AnswerHistory } from "./AnswerHistory";

const UNDO_MS = 6000;

function Transcript({ sessionId, endedAt }: { sessionId: string; endedAt: number | null }) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<{ id: string; turns: TranscriptTurn[]; error: string } | null>(null);

  useEffect(() => {
    let active = true;
    commands
      .getSessionTranscript(sessionId)
      .then((turns) => {
        if (active) setLoaded({ id: sessionId, turns, error: "" });
      })
      .catch((err: unknown) => {
        if (active) setLoaded({ id: sessionId, turns: [], error: formatIpcError(err) });
      });
    return () => {
      active = false;
    };
  }, [sessionId, endedAt]);

  const current = loaded?.id === sessionId ? loaded : null;
  if (!current) return null;
  if (current.error) return <p role="alert" className="text-xs text-bad">{current.error}</p>;
  if (current.turns.length === 0) return <p className="text-muted">{t("history.noTurns")}</p>;

  return (
    <details>
      <summary className="cursor-pointer text-[13px] text-accent">
        {t("history.transcript", { total: current.turns.length })}
      </summary>
      <div data-testid="main-transcript-feed" className="mt-2 space-y-2 select-text">
        {current.turns.map((turn) => (
          <p key={turn.id} className="text-[13px] leading-5">
            <span className={`mr-1.5 font-semibold ${turn.speaker === "Interviewer" ? "text-ink" : "text-subtle"}`}>
              {t(turn.speaker === "Interviewer" ? "live.interviewer" : "live.you")}
            </span>
            <span className="text-muted">{turn.text}</span>
          </p>
        ))}
      </div>
    </details>
  );
}

interface HistoryViewProps {
  sessions: SessionSummary_Serialize[];
  selectedId: string | null;
  liveId: string | null;
  onSelect: (id: string | null) => void;
  onDeleted: (sessions: SessionSummary_Serialize[]) => void;
  onError: (error: unknown) => void;
}

export function HistoryView({ sessions, selectedId, liveId, onSelect, onDeleted, onError }: HistoryViewProps) {
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<string | null>(null);

  const visible = sessions.filter((session) => session.id !== pending);
  const selected = visible.find((session) => session.id === selectedId) ?? null;
  const date = (ms: number | null) =>
    ms === null ? "" : new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(ms);

  // Deleting waits a few seconds so it can be undone.
  async function commit() {
    const id = pendingRef.current;
    pendingRef.current = null;
    if (timer.current) clearTimeout(timer.current);
    if (!id) return;
    try {
      await commands.deleteSavedSession(id);
      onDeleted(await commands.listSavedSessions());
    } catch (err) {
      onError(err);
    } finally {
      setPending((current) => (current === id ? null : current));
    }
  }
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => () => void commitRef.current(), []);

  function remove(id: string) {
    void commit();
    pendingRef.current = id;
    setPending(id);
    timer.current = setTimeout(() => void commitRef.current(), UNDO_MS);
    if (selectedId === id) onSelect(sessions.find((session) => session.id !== id)?.id ?? null);
  }

  function undo() {
    if (timer.current) clearTimeout(timer.current);
    const id = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    if (id) onSelect(id);
  }

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label={t("history.title")} className="w-64 flex-none overflow-y-auto border-r border-line p-3">
        <h1 className="px-2 pt-1 pb-3 font-serif text-[22px] font-semibold">{t("history.title")}</h1>
        {visible.length === 0 && <p className="px-2 text-muted">{t("history.empty")}</p>}
        <ul className="space-y-0.5">
          {visible.map((session) => (
            <li key={session.id}>
              <button type="button" aria-current={session.id === selected?.id ? "true" : undefined}
                onClick={() => onSelect(session.id)}
                className="w-full rounded-control px-2 py-1.5 text-left hover:bg-hover aria-[current]:bg-raised">
                <span className="block truncate font-medium">{session.title}</span>
                <span className="block text-xs text-subtle">
                  {session.id === liveId ? t("history.live") : date(session.started_at_ms)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          {selected ? (
            <div className="max-w-[660px] space-y-5">
              <header className="flex flex-wrap items-start gap-3">
                <div className="min-w-48 flex-1">
                  <h2 className="font-serif text-2xl leading-8 font-medium select-text">{selected.title}</h2>
                  <p className="hint">{date(selected.started_at_ms)}</p>
                </div>
                <button type="button" className="btn btn-quiet btn-danger" disabled={selected.id === liveId}
                  aria-label={`${t("history.delete")} ${selected.title}`} onClick={() => remove(selected.id)}>
                  {t("history.delete")}
                </button>
              </header>
              <AnswerHistory sessionId={selected.id} />
              {selected.id === liveId
                ? <p data-testid="history-live-note" className="hint">{t("live.inOverlay")}</p>
                : <Transcript sessionId={selected.id} endedAt={selected.ended_at_ms} />}
            </div>
          ) : (
            visible.length > 0 && <p className="text-muted">{t("answerHistory.selectSession")}</p>
          )}
        </div>
        {pending && (
          <div role="status" className="flex flex-none items-center gap-3 border-t border-line px-8 py-3">
            <span className="flex-1">{t("history.deleted")}</span>
            <button type="button" className="btn" onClick={undo}>{t("history.undo")}</button>
          </div>
        )}
      </div>
    </div>
  );
}
