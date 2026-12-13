import { useEffect, useState } from "react";

import { commands, type AnswerSettings, type PermissionStatus } from "../bindings";

export const ANSWER_SIZE_KEY = "rya.answer-size";
export const ANSWER_SIZES = [15, 17, 19, 22] as const;

export function readAnswerSize(): number {
  const stored = Number(window.localStorage.getItem(ANSWER_SIZE_KEY));
  return (ANSWER_SIZES as readonly number[]).includes(stored) ? stored : 17;
}

export function permissionsMissing(status: PermissionStatus | null): boolean {
  return status !== null && (status.screen_recording !== "Granted" || status.microphone !== "Granted");
}

/** Read-only facts the overlay shows. `refreshKey` re-reads them, e.g. when a session starts. */
export function useAnswerContext(refreshKey: string) {
  const [settings, setSettings] = useState<AnswerSettings | null>(null);
  const [permissions, setPermissions] = useState<PermissionStatus | null>(null);
  const [size, setSize] = useState(readAnswerSize);

  useEffect(() => {
    let active = true;
    // Both only improve what is shown, so a failed read is simply left out.
    void commands.getAnswerSettings().then((next) => active && setSettings(next)).catch(() => {});
    void commands.getPermissionStatus().then((next) => active && setPermissions(next)).catch(() => {});
    return () => {
      active = false;
    };
  }, [refreshKey]);

  useEffect(() => {
    const onStorage = () => setSize(readAnswerSize());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return { settings, permissions, size };
}
