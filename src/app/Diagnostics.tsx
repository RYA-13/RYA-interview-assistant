import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  commands, events, type OverlayDiagnosticReport_Serialize, type SystemAudioPermissionStatus,
  type SystemAudioSpikeStatus_Serialize,
} from "../bindings";
import { formatIpcError } from "../utils/error";

/** Checks of the native macOS features the app depends on. Development builds only. */
export default function Diagnostics() {
  const { t } = useTranslation();
  const [report, setReport] = useState<OverlayDiagnosticReport_Serialize | null>(null);
  const [permission, setPermission] = useState<SystemAudioPermissionStatus | null>(null);
  const [audio, setAudio] = useState<SystemAudioSpikeStatus_Serialize | null>(null);
  const [level, setLevel] = useState(-60);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const stops: Array<() => void> = [];
    const keep = (listening: Promise<() => void>) => {
      listening
        .then((stop) => {
          if (active) stops.push(stop);
          else stop();
        })
        .catch(() => {});
    };
    keep(events.systemAudioStateEvent.listen((event) => {
      if (active) setAudio(event.payload);
    }));
    keep(events.systemAudioLevelEvent.listen((event) => {
      if (!active) return;
      setLevel(event.payload.db ?? -60);
      setAudio((current) => current && ({
        ...current,
        buffers_received: event.payload.buffers_received,
        samples_received: event.payload.samples_received,
      }));
    }));
    commands.getSystemAudioSpikeStatus()
      .then((status) => { if (active) setAudio(status); })
      .catch((err: unknown) => { if (active) setError(formatIpcError(err)); });
    return () => {
      active = false;
      for (const stop of stops) stop();
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(formatIpcError(err));
    }
  }

  const flag = (value: boolean | null | undefined) =>
    value === null || value === undefined
      ? t("spikes.spike1.unavailable")
      : t(value ? "spikes.spike1.yes" : "spikes.spike1.no");

  return (
    <div className="mt-3 space-y-4 text-[13px]">
      <p className="hint">{t("spikes.description")}</p>

      <div className="space-y-2">
        <h3 className="font-medium">{t("spikes.spike1.title")}</h3>
        <button type="button" className="btn"
          onClick={() => void run(async () => setReport(await commands.probeOverlayCapabilities()))}>
          {t("spikes.spike1.runCheck")}
        </button>
        <p className="hint">
          {t("spikes.spike1.checklistTitle")} {t("spikes.spike1.checklist1")} {t("spikes.spike1.checklist2")}
        </p>
        {report && (
          <dl data-testid="spike1-report" className="grid grid-cols-2 gap-x-4 gap-y-1 text-muted">
            <dt>{t("spikes.spike1.overlayExists")}</dt><dd>{flag(report.overlay_exists)}</dd>
            <dt>{t("spikes.spike1.decorated")}</dt><dd>{flag(report.decorated)}</dd>
            <dt>{t("spikes.spike1.alwaysOnTop")}</dt><dd>{flag(report.always_on_top)}</dd>
            <dt>{t("spikes.spike1.osContentProtected")}</dt><dd>{flag(report.os_content_protected)}</dd>
            <dt>{t("spikes.spike1.osIgnoresMouse")}</dt><dd>{flag(report.os_ignores_mouse_events)}</dd>
            <dt>{t("spikes.spike1.osTransparent")}</dt><dd>{flag(report.os_transparent)}</dd>
          </dl>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="font-medium">{t("spikes.spike2.title")}</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn"
            onClick={() => void run(async () => setPermission(await commands.probeSystemAudioPermission()))}>
            {t("spikes.spike2.checkPermission")}
          </button>
          <button type="button" className="btn"
            onClick={() => void run(async () => setPermission(await commands.requestSystemAudioPermission()))}>
            {t("spikes.spike2.requestPermission")}
          </button>
          <button type="button" className="btn"
            onClick={() => void run(async () => setAudio(
              audio?.capturing ? await commands.stopSystemAudioSpike() : await commands.startSystemAudioSpike(),
            ))}>
            {t(audio?.capturing ? "spikes.spike2.stopCapture" : "spikes.spike2.startCapture")}
          </button>
        </div>
        {permission && (
          <p data-testid="spike2-permission" className="text-muted">
            {t(permission.granted ? "spikes.spike2.permissionGranted" : "spikes.spike2.permissionMissing")}
            {" · "}{permission.detail}
          </p>
        )}
        {audio && (
          <p data-testid="spike2-meter" className="font-mono text-xs text-muted">
            {t("spikes.spike2.formatValue", { rate: audio.sample_rate_hz, channels: audio.channels })}
            {" · "}{t("spikes.spike2.buffers")} {audio.buffers_received}
            {" · "}{level.toFixed(1)} dB
          </p>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </div>
  );
}
