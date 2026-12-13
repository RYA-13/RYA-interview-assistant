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
export function PermissionGuide() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PermissionStatus | null>(null);
  const [error, setError] = useState("");
  const screenWasMissing = useRef(false);
  const [restartReady, setRestartReady] = useState(false);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      commands
        .getPermissionStatus()
        .then((next) => {
          if (!active || !next) return;
          if (next.screen_recording === "Denied") screenWasMissing.current = true;
          else if (next.screen_recording === "Granted" && screenWasMissing.current) setRestartReady(true);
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

  return (
    <section className="rya-audio-card" aria-labelledby="permission-guide-title" data-testid="permission-guide">
      <div className="rya-audio-card-heading">
        <h3 id="permission-guide-title" style={{ margin: 0, fontSize: 14, display: "flex", gap: 7, alignItems: "center" }}>
          <ShieldAlert size={17} aria-hidden="true" />{t("permissions.title")}
        </h3>
      </div>
      {rows.length > 0 && <p className="rya-muted">{t("permissions.intro")}</p>}
      {rows.map((row) => (
        <div key={row.pane} className="rya-audio-feedback">
          <div>
            <strong>{row.label}</strong>{" "}
            <span className="rya-error" role="status">{t(`permissions.state.${row.state}`)}</span>
            <p className="rya-muted">{row.why}</p>
          </div>
          {row.state !== "Restricted" && (
            <button type="button" className="rya-button" onClick={() => void run(() => commands.openPrivacySettings(row.pane))}>
              {t("permissions.openSettings")}
            </button>
          )}
        </div>
      ))}
      {status.screen_recording === "Denied" && <p className="rya-muted">{t("permissions.restartHint")}</p>}
      {restartReady && (
        <div className="rya-audio-feedback">
          <p className="rya-muted">{t("permissions.restartReady")}</p>
          <button type="button" className="rya-button rya-primary" onClick={() => void run(() => commands.restartApp())}>
            <RotateCcw size={15} />{t("permissions.restart")}
          </button>
        </div>
      )}
      {error && <p className="rya-error" role="alert">{error}</p>}
    </section>
  );
}
