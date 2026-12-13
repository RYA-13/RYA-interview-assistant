import { useCallback, useEffect, useRef, useState } from "react";

import type { AnswerState } from "../bindings";

/** An automatic answer waits this long after your last word before replacing what you are reading. */
export const HOLD_AFTER_SPEECH_MS = 4000;
/** A request made this recently by hand is shown at once. */
const MANUAL_WINDOW_MS = 3000;
const MAX_HISTORY = 10;

export interface HeldAnswer {
  /** The answer on screen. */
  shown: AnswerState | null;
  /** A newer answer that is waiting for you to finish speaking. */
  waiting: AnswerState | null;
  isLatest: boolean;
  hasOlder: boolean;
  showOlder: () => void;
  showLatest: () => void;
  /** Feed every accepted answer snapshot through here. */
  accept: (answer: AnswerState) => void;
  /** Call when the user asks for an answer themselves. */
  markManual: () => void;
  /** Call whenever the user's own speech is heard. */
  markSpeech: () => void;
}

interface State {
  history: AnswerState[];
  shownId: string;
  /** The user went back to an older answer, so nothing should move the screen. */
  browsing: boolean;
}

export function useHeldAnswer(): HeldAnswer {
  const [{ history, shownId, browsing }, setState] = useState<State>({ history: [], shownId: "", browsing: false });
  const spokeAt = useRef(Number.NEGATIVE_INFINITY);
  const manualAt = useRef(Number.NEGATIVE_INFINITY);

  const accept = useCallback((next: AnswerState) => {
    if (!next.id) return;
    const now = Date.now();
    const manual = now - manualAt.current < MANUAL_WINDOW_MS;
    const speaking = now - spokeAt.current < HOLD_AFTER_SPEECH_MS;
    setState((previous) => {
      if (previous.history.some((entry) => entry.id === next.id)) {
        return { ...previous, history: previous.history.map((entry) => (entry.id === next.id ? next : entry)) };
      }
      // Decide once, when a new answer first appears, whether it may take over the screen.
      const reading = previous.history.find((entry) => entry.id === previous.shownId);
      return {
        history: [...previous.history, next].slice(-MAX_HISTORY),
        shownId: reading?.text && speaking && !manual ? previous.shownId : next.id,
        browsing: false,
      };
    });
  }, []);

  const latest = history.at(-1) ?? null;
  const latestId = latest?.id ?? "";
  const shown = history.find((entry) => entry.id === shownId) ?? latest;
  const index = history.findIndex((entry) => entry.id === shown?.id);
  const isLatest = !latest || shown?.id === latest.id;
  const holding = !isLatest && !browsing;

  // A held answer appears by itself once you have been quiet for a moment.
  useEffect(() => {
    if (!holding) return;
    const timer = window.setInterval(() => {
      if (Date.now() - spokeAt.current >= HOLD_AFTER_SPEECH_MS) {
        setState((previous) => ({ ...previous, shownId: latestId }));
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [holding, latestId]);

  const showLatest = useCallback(() => {
    setState((previous) => ({ ...previous, shownId: previous.history.at(-1)?.id ?? "", browsing: false }));
  }, []);
  const showOlder = useCallback(() => {
    setState((previous) => {
      const current = previous.history.findIndex((entry) => entry.id === previous.shownId);
      const from = current < 0 ? previous.history.length - 1 : current;
      return from <= 0 ? previous : { ...previous, shownId: previous.history[from - 1].id, browsing: true };
    });
  }, []);
  const markManual = useCallback(() => {
    manualAt.current = Date.now();
    showLatest();
  }, [showLatest]);
  const markSpeech = useCallback(() => {
    spokeAt.current = Date.now();
  }, []);

  return {
    shown,
    waiting: holding ? latest : null,
    isLatest,
    hasOlder: index > 0,
    showOlder,
    showLatest,
    accept,
    markManual,
    markSpeech,
  };
}
