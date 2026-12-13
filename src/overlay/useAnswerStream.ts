import { useCallback, useEffect, useRef, useState } from "react";

import { commands, events, type AnswerState, type AnswerStyle } from "../bindings";
import { AnswerStateTracker } from "../utils/answerState";
import { formatIpcError } from "../utils/error";

export type PendingAnswerAction = "start" | "cancel" | null;

export interface AnswerStream {
  state: AnswerState | null;
  pending: PendingAnswerAction;
  /** Error from a rejected command. Backend failures during a run live in `state.error`. */
  commandError: string | null;
  /** `style` answers the same question again, shorter or as points. */
  start: (retry: boolean, style?: AnswerStyle) => Promise<void>;
  cancel: () => Promise<void>;
}

/**
 * Streams the current answer from the backend. `onAnswer` sees every accepted snapshot and must be
 * stable across renders.
 *
 * Every snapshot, whether from the initial read, a command result or an event,
 * goes through one tracker so a slow response cannot overwrite newer tokens.
 */
export function useAnswerStream(onAnswer: (answer: AnswerState) => void): AnswerStream {
  const [state, setState] = useState<AnswerState | null>(null);
  const [pending, setPending] = useState<PendingAnswerAction>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const trackerRef = useRef(new AnswerStateTracker());
  const pendingRef = useRef<PendingAnswerAction>(null);
  const mountedRef = useRef(false);

  const apply = useCallback((next: AnswerState) => {
    if (!mountedRef.current) return;
    const accepted = trackerRef.current.accept(next);
    if (!accepted) return;
    setState(accepted);
    setCommandError(null);
    onAnswer(accepted);
  }, [onAnswer]);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let unlisten: (() => void) | null = null;

    const setup = async () => {
      try {
        const stop = await events.answerStateEvent.listen((event) => {
          if (active) apply(event.payload);
        });
        if (active) unlisten = stop;
        else stop();
      } catch {
        // Event bridge is unavailable in isolated environments.
      }
      try {
        // Read after subscribing so no event falls between the two.
        const initial = await commands.getAnswerState();
        if (active) apply(initial);
      } catch (err) {
        if (active) setCommandError(formatIpcError(err));
      }
    };
    void setup();

    return () => {
      active = false;
      mountedRef.current = false;
      unlisten?.();
    };
  }, [apply]);

  const run = useCallback(
    async (action: "start" | "cancel", call: () => Promise<AnswerState>) => {
      if (pendingRef.current === action) return;
      pendingRef.current = action;
      setPending(action);
      setCommandError(null);
      try {
        apply(await call());
      } catch (err) {
        if (mountedRef.current) setCommandError(formatIpcError(err));
      } finally {
        if (pendingRef.current === action) {
          pendingRef.current = null;
          if (mountedRef.current) setPending(null);
        }
      }
    },
    [apply],
  );

  const start = useCallback(
    async (retry: boolean, style?: AnswerStyle) => {
      if (trackerRef.current.snapshot?.phase === "Streaming") return;
      await run("start", () => commands.startAnswer(retry, style ?? null));
    },
    [run],
  );

  const cancel = useCallback(async () => {
    if (trackerRef.current.snapshot?.phase !== "Streaming") return;
    await run("cancel", () => commands.cancelAnswer());
  }, [run]);

  return { state, pending, commandError, start, cancel };
}
