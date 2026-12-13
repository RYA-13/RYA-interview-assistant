import { useEffect, useState } from "react";

import { events, type SpeakerRole } from "../bindings";

/** Time since a session started, as mm:ss. Empty while there is no session. */
export function useElapsed(since: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return since === null ? "" : clock(now - since);
}

export function clock(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Microphone and interviewer levels as 0 to 1, from the live session. */
export function useLevels(): Record<SpeakerRole, number> {
  const [levels, setLevels] = useState<Record<SpeakerRole, number>>({ You: 0, Interviewer: 0 });
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    events.sessionAudioLevelEvent
      .listen((event) => {
        if (!active) return;
        const level = Math.min(1, Math.max(0, ((event.payload.db ?? -60) + 60) / 60));
        setLevels((current) => ({ ...current, [event.payload.speaker]: level }));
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
  }, []);
  return levels;
}
