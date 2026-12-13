import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, ShieldAlert } from "lucide-react";

import { commands, type PermissionState, type PermissionStatus, type PrivacyPane } from "../bindings";
import { formatIpcError } from "../utils/error";

const POLL_MS = 2000;

type Row = { pane: PrivacyPane; label: string; why: string; state: PermissionState };

/** The permissions that block a live session, in the order the user should fix them. */
export function missingPermissions(status: PermissionStatus): Array<{ pane: PrivacyPane; state: PermissionState }> {
  const rows: Array<{ pane: PrivacyPane; state: PermissionState }> = [
    { pane: "ScreenRecording", state: status.screen_recording },
    { pane: "Microphone", state: status.microphone },
  ];
  if (status.speech_required) rows.push({ pane: "SpeechRecognition", state: status.speech_recognition });
  // "Not asked yet" is fine: macOS asks when the session starts.
  return rows.filter((row) => row.state !== "Granted" && row.state !== "NotDetermined");
}

/**
 * Explains which macOS permission is missing, jumps to the right System Settings pane, and keeps
 * checking so the row turns green as soon as the user flips the switch. Screen Recording only
 * applies to a freshly launched app, so once it turns on the guide offers a restart.
 * Renders nothing while everything is fine.
 */
export function PermissionGuide({ onGranted }: { onGranted?: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [error, setError] = useState("");
  const screenWasMissing = useRef(false);
  const wasMissing = useRef(false);
  const granted = useRef(onGranted);
  useEffect(() => {
    granted.current = onGranted;
  }, [onGranted]);
  const [restartReady, setRestartReady] = useState(false);
  // macOS often keeps reporting the old answer to a running app, so a restart is offered as soon
  // as the user has been sent to grant Screen Recording, not only once the status turns green.
  const [screenAsked, setScreenAsked] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      commands
        .getPermissionStatus()
        .then((next) => {
          if (!active || !next) return;
          if (next.screen_recording === "Denied") screenWasMissing.current = true;
          else if (next.screen_recording === "Granted" && screenWasMissing.current) setRestartReady(true);
          const missing = missingPermissions(next).length > 0;
          if (!missing && wasMissing.current) granted.current?.();
          wasMissing.current = missing;
          setStatus(next);
        })
        // Without a readable status the guide stays hidden; start errors still explain the problem.
        .catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  if (!status) return null;
  const missing = missingPermissions(status);
  if (missing.length === 0 && !restartReady) return null;

  const labels: Record<PrivacyPane, { label: string; why: string }> = {
    ScreenRecording: { label: t("permissions.screenRecording"), why: t("permissions.screenRecordingWhy") },
    Microphone: { label: t("permissions.microphone"), why: t("permissions.microphoneWhy") },
    SpeechRecognition: { label: t("permissions.speechRecognition"), why: t("permissions.speechRecognitionWhy") },
  };
  const rows: Row[] = missing.map(({ pane, state }) => ({ pane, state, ...labels[pane] }));

  async function run(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(formatIpcError(err));
    }
  }

  async function askForScreenRecording() {
    await run(() => commands.requestSystemAudioPermission());
    setScreenAsked(true);
  }

  async function openSettings(pane: PrivacyPane) {
    await run(() => commands.openPrivacySettings(pane));
    if (pane === "ScreenRecording") setScreenAsked(true);
  }

  const offerRestart = restartReady || (screenAsked && status.screen_recording === "Denied");

  return (
    <section className="mt-6 rounded-panel bg-surface px-6 py-5" aria-labelledby="permission-guide-title"
      data-testid="permission-guide">
      <h2 id="permission-guide-title" className="flex items-center gap-2 text-lg font-semibold">
        <ShieldAlert size={20} aria-hidden="true" className="text-warn" />{t("permissions.title")}
      </h2>
      {rows.length > 0 && <p className="mt-1 text-muted">{t("permissions.intro")}</p>}
      {rows.map((row) => (
        <div key={row.pane} className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <div className="min-w-48 flex-1">
            <strong className="font-semibold">{row.label}</strong>{" "}
            <span className="text-xs text-warn" role="status">{t(`permissions.state.${row.state}`)}</span>
            <p className="hint">{row.why}</p>
          </div>
          {row.pane === "ScreenRecording" && row.state === "Denied" && (
            // macOS only lists an app under Screen Recording once the app has asked for it.
            <button type="button" className="btn btn-primary" onClick={() => void askForScreenRecording()}>
              {t("permissions.request")}
            </button>
          )}
          {row.state !== "Restricted" && (
            <button type="button" className="btn" onClick={() => void openSettings(row.pane)}>
              {t("permissions.openSettings")}
            </button>
          )}
        </div>
      ))}
      {status.screen_recording === "Denied" && <p className="hint mt-3">{t("permissions.restartHint")}</p>}
      {offerRestart && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="min-w-48 flex-1 text-muted">
            {t(restartReady ? "permissions.restartReady" : "permissions.restartAfterAsk")}
          </p>
          <button type="button" className={restartReady ? "btn btn-primary" : "btn"}
            onClick={() => void run(() => commands.restartApp())}>
            <RotateCcw size={15} aria-hidden="true" />{t("permissions.restart")}
          </button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-bad" role="alert">{error}</p>}
    </section>
  );
}
