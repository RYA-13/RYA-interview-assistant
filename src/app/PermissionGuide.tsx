import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw, ShieldAlert } from "lucide-react";

import { commands, type PermissionState, type PrivacyPane } from "../bindings";
import { formatIpcError } from "../utils/error";
import { PermissionRequestButton } from "./PermissionRequestButton";
import type { Permissions } from "./usePermissionStatus";

type Row = { pane: PrivacyPane; label: string; why: string; state: PermissionState };

export function PermissionGuide({ permissions }: { permissions: Permissions }) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const { status, restartReady, missing } = permissions;
  if (!status || !permissions.blocked) return null;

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
      <h2 id="permission-guide-title" className="flex items-center gap-2 text-lg font-semibold">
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
          <PermissionRequestButton pane={row.pane} state={row.state} label={row.label} permissions={permissions}
            onError={setError} className="btn btn-primary" />
          {row.state === "Denied" && (
            <button type="button" className="btn" onClick={() => void run(() => permissions.openSettings(row.pane))}>
              {t("permissions.openSettings")}
            </button>
          )}
        </div>
      ))}
      {status.screen_recording === "Denied" && (
        <p className="hint mt-3">{t("permissions.screenRecordingAdd")} {t("permissions.restartHint")}</p>
      )}
      {permissions.offerRestart && <RestartPrompt ready={restartReady} onError={setError} />}
      {error && <p className="mt-2 text-xs text-bad" role="alert">{error}</p>}
    </section>
  );
}

/** `ready` once macOS reports the access as on; before that the restart is only a suggestion. */
export function RestartPrompt({ ready, onError }: { ready: boolean; onError: (message: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <p className="min-w-48 flex-1 text-muted">{t(ready ? "permissions.restartReady" : "permissions.restartAfterAsk")}</p>
      <button type="button" className={ready ? "btn btn-primary" : "btn"}
        onClick={() => void commands.restartApp().catch((err: unknown) => onError(formatIpcError(err)))}>
        <RotateCcw size={15} aria-hidden="true" />{t("permissions.restart")}
      </button>
    </div>
  );
}
