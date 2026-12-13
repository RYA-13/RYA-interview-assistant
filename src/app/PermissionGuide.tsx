import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, ShieldAlert } from "lucide-react";

import { commands, type PermissionState, type PermissionStatus, type PrivacyPane } from "../bindings";
import { formatIpcError } from "../utils/error";
import { PermissionRequestButton } from "./PermissionRequestButton";
import { usePermissionStatus } from "./usePermissionStatus";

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
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { status, restartReady } = usePermissionStatus(revision, POLL_MS);
  const wasMissing = useRef(false);
  const missing = status ? missingPermissions(status) : [];

  useEffect(() => {
    if (wasMissing.current && missing.length === 0) onGranted?.();
    wasMissing.current = missing.length > 0;
  }, [missing.length, onGranted]);

  if (!status) return null;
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
    <section className="mt-6 rounded-panel bg-surface px-6 py-5" aria-labelledby="permission-guide-title"
      data-testid="permission-guide">
      <h2 id="permission-guide-title" className="flex items-center gap-2 font-serif text-lg font-semibold">
        <ShieldAlert size={20} aria-hidden="true" className="text-warn" />{t("permissions.title")}
      </h2>
      {rows.length > 0 && <p className="mt-1 text-muted">{t("permissions.intro")}</p>}
      {rows.map((row) => (
        <div key={row.pane} className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <div className="min-w-48 flex-1">
            <strong className="font-semibold">{row.label}</strong>{" "}
            <span className="text-xs text-warn" role="status">{t(`permissions.state.${row.state}`)}</span>
            <p className="hint">{row.pane === "SpeechRecognition" && row.state === "Restricted"
              ? t("settings.stt.apple.restrictedHint") : row.why}</p>
          </div>
          <PermissionRequestButton pane={row.pane} state={row.state} label={row.label}
            onRequested={() => { setError(""); setRevision((value) => value + 1); }}
            onError={(err) => setError(formatIpcError(err))} />
          {row.state !== "Restricted" && (
            <button type="button" className="btn" onClick={() => void run(() => commands.openPrivacySettings(row.pane))}>
              {t("permissions.openSettings")}
            </button>
          )}
        </div>
      ))}
      {status.screen_recording === "Denied" && (
        <p className="hint mt-3">{t("permissions.screenRecordingAdd")} {t("permissions.restartHint")}</p>
      )}
      {restartReady && <RestartPrompt onError={setError} />}
      {error && <p className="mt-2 text-xs text-bad" role="alert">{error}</p>}
    </section>
  );
}

export function RestartPrompt({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <p className="min-w-48 flex-1 text-muted">{t("permissions.restartReady")}</p>
      <button type="button" className="btn btn-primary"
        onClick={() => void commands.restartApp().catch((err: unknown) => onError(formatIpcError(err)))}>
        <RotateCcw size={15} aria-hidden="true" />{t("permissions.restart")}
      </button>
    </div>
  );
}
