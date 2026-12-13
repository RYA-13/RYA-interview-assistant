import { useEffect, useState } from "react";

import { commands, type PermissionState, type PermissionStatus, type PrivacyPane } from "../bindings";
import { formatIpcError } from "../utils/error";

export type Permissions = ReturnType<typeof usePermissionStatus>;

export function missingPermissions(status: PermissionStatus) {
  const rows: Array<{ pane: PrivacyPane; state: PermissionState }> = [
    { pane: "ScreenRecording", state: status.screen_recording },
    { pane: "Microphone", state: status.microphone },
  ];
  if (status.speech_required) rows.push({ pane: "SpeechRecognition", state: status.speech_recognition });
  // Apple Speech can still ask for permission when the session starts.
  return rows.filter(({ pane, state }) => state === "Denied" || state === "Restricted" ||
    (pane === "Microphone" && state === "NotDetermined"));
}

export function usePermissionStatus(revision: number) {
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [screenWasMissing, setScreenWasMissing] = useState(false);
  const [screenRequested, setScreenRequested] = useState(false);
  const [screenSettingsOpened, setScreenSettingsOpened] = useState(false);
  const [requestRevision, setRequestRevision] = useState(0);
  const [error, setError] = useState("");

  function onRequested(pane: PrivacyPane) {
    // macOS can return without a dialog after the first screen recording request.
    if (pane === "ScreenRecording") setScreenRequested(true);
    setRequestRevision((value) => value + 1);
  }

  async function openSettings(pane: PrivacyPane) {
    await commands.openPrivacySettings(pane);
    if (pane === "ScreenRecording") setScreenSettingsOpened(true);
  }

  useEffect(() => {
    let latest = 0;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      // Focus changes and polling can overlap while macOS closes a permission dialog.
      clearTimeout(timer);
      const request = ++latest;
      try {
        const next = await commands.getPermissionStatus();
        if (request !== latest || !next) return;
        if (next.screen_recording === "Denied") setScreenWasMissing(true);
        if (next.screen_recording === "Granted") {
          setScreenRequested(false);
          setScreenSettingsOpened(false);
        }
        setStatus(next);
        setError("");
        if (!missingPermissions(next).some(({ state }) => state === "Denied")) return;
      } catch (err) {
        if (request !== latest) return;
        setError(formatIpcError(err));
      }
      timer = setTimeout(refresh, 2000);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      latest++;
      clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [revision, requestRevision]);

  const restartReady = screenWasMissing && status?.screen_recording === "Granted";
  const missing = status ? missingPermissions(status) : [];
  const blocked = restartReady || missing.length > 0;
  // macOS often keeps reporting the old answer to a running app, so someone who was sent to turn
  // Screen Recording on can restart even while it still reads as off.
  const offerRestart = restartReady || (screenSettingsOpened && status?.screen_recording === "Denied");
  return {
    status, missing, blocked, restartReady, offerRestart, screenRequested, requestRevision,
    onRequested, openSettings, error,
  };
}
