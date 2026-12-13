import { useEffect, useRef, useState } from "react";

import { events, type SpeakerRole } from "../bindings";
import { isTerminalPhase } from "../utils/answerState";
import { useLevels } from "../utils/live";

const SAMPLE_MS = 500;
/** 30 seconds of level history. */
export const SAMPLES = 60;

export type Levels = Record<SpeakerRole, number[]>;

export function useLevelHistory(): Levels {
  const levels = useLevels();
  const latest = useRef(levels);
  useEffect(() => {
    latest.current = levels;
  }, [levels]);
  const [history, setHistory] = useState<Levels>({ You: [], Interviewer: [] });
  useEffect(() => {
    const timer = setInterval(() => {
      setHistory((current) => ({
        You: [...current.You, latest.current.You].slice(-SAMPLES),
        Interviewer: [...current.Interviewer, latest.current.Interviewer].slice(-SAMPLES),
      }));
    }, SAMPLE_MS);
    return () => clearInterval(timer);
  }, []);
  return history;
}

export interface LogEntry {
  key: string;
  at: number;
  kind: "question" | "shown" | "failed" | "cancelled";
  /** Which question of the session this is. */
  number: number;
  seconds?: number;
}

/**
 * What happened during the session, newest first. Only the fact and the time: the words
 * themselves stay in the overlay, which is the one window hidden from screen sharing.
 */
export function useSessionLog(sessionId: string | null): LogEntry[] {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    const seen = new Map<string, { at: number; number: number; done: boolean }>();
    events.answerStateEvent
      .listen((event) => {
        const answer = event.payload;
        if (!active || answer.session_id !== sessionId || !answer.id) return;
        const now = Date.now();
        const added: LogEntry[] = [];
        let known = seen.get(answer.id);
        if (!known) {
          known = { at: now, number: seen.size + 1, done: false };
          seen.set(answer.id, known);
          added.push({ key: `${answer.id}-q`, at: now, kind: "question", number: known.number });
        }
        if (!known.done && isTerminalPhase(answer.phase)) {
          known.done = true;
          const kind = answer.phase === "Complete" ? "shown" : answer.phase === "Failed" ? "failed" : "cancelled";
          added.push({
            key: `${answer.id}-a`, at: now, kind, number: known.number, seconds: (now - known.at) / 1000,
          });
        }
        if (added.length > 0) setEntries((current) => [...added.reverse(), ...current]);
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [sessionId]);
  return entries;
}
