import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

import { commands, events, type AudioDevices } from "../bindings";
import { Meter } from "../ui/Meter";
import { formatIpcError } from "../utils/error";
import { PermissionGuide } from "./PermissionGuide";
import type { Permissions } from "./usePermissionStatus";

let nextCheck = 0;
let captureQueue = Promise.resolve();

function queueCapture(operation: () => Promise<unknown>) {
  const result = captureQueue.then(operation);
  captureQueue = result.then(() => undefined, () => undefined);
  return result;
}

type Reading = {
  key: string;
  rms: number;
  error: string | null;
};

const meterLevel = (rms: number) => Math.min(1, Math.sqrt(rms) * 2.15);

/**
 * Listens to the other side of the call while the dialog is open. RYA's own sounds are excluded
 * from system audio, so only another app can prove this works.
 */
function useSystemAudioCheck() {
  const [rms, setRms] = useState(0);
  const [heard, setHeard] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    events.systemAudioLevelEvent
      .listen((event) => {
        if (!active) return;
        const next = event.payload.rms ?? 0;
        setRms(next);
        if (next > 0.012) setHeard(true);
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    void queueCapture(() => commands.startSystemAudioSpike()).catch((err: unknown) => {
      if (active) setError(formatIpcError(err));
    });
    return () => {
      active = false;
      unlisten?.();
      void queueCapture(() => commands.stopSystemAudioSpike()).catch(() => {});
    };
  }, []);

  return { rms, heard, error };
}

export function AudioCheckDialog({ permissions, onCancel, onStart }: {
  permissions: Permissions;
  onCancel: () => void;
  onStart: (microphoneId: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const checkId = useRef<string | null>(null);
  const [devices, setDevices] = useState<AudioDevices>({ inputs: [], outputs: [] });
  const [microphone, setMicrophone] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState<Reading | null>(null);
  const [deviceError, setDeviceError] = useState("");
  const [speakerStatus, setSpeakerStatus] = useState<"idle" | "playing" | "played">("idle");
  const [speakerError, setSpeakerError] = useState("");
  const [startError, setStartError] = useState("");
  const [starting, setStarting] = useState(false);
  const system = useSystemAudioCheck();
  const key = JSON.stringify([microphone, attempt]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let active = true;
    commands.listAudioDevices()
      .then((result) => { if (active) { setDevices(result); setDeviceError(""); } })
      .catch((err: unknown) => { if (active) setDeviceError(formatIpcError(err)); });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    let active = true;
    let frame: ReturnType<typeof setTimeout> | undefined;
    const id = `audio-check-${++nextCheck}`;
    checkId.current = id;
    const poll = async () => {
      try {
        const sample = await commands.microphoneCheckReading(id);
        if (!active) return;
        if (!sample) return;
        setReading({ key, rms: sample.rms ?? 0, error: sample.error });
        if (!sample.error) frame = setTimeout(() => void poll(), 85);
      } catch (err) {
        if (active) setReading({ key, rms: 0, error: formatIpcError(err) });
      }
    };
    void queueCapture(() => commands.startMicrophoneCheck(id, microphone || null))
      .then(() => { if (active) void poll(); })
      .catch((err: unknown) => { if (active) setReading({ key, rms: 0, error: formatIpcError(err) }); });
    return () => {
      active = false;
      clearTimeout(frame);
      void queueCapture(() => commands.stopMicrophoneCheck(id)).catch(() => {});
    };
  }, [key, microphone]);

  const current = reading?.key === key ? reading : null;
  const heard = !current?.error && (current?.rms ?? 0) > 0.012;
  const tonePlaying = speakerStatus === "playing";

  async function playTone() {
    setSpeakerStatus("playing");
    setSpeakerError("");
    try {
      await commands.testSpeaker(speaker || null);
      setSpeakerStatus("played");
    } catch (err) {
      setSpeakerError(formatIpcError(err));
      setSpeakerStatus("idle");
    }
  }

  async function start() {
    const id = checkId.current;
    if (!id || starting) return;
    setStarting(true);
    setStartError("");
    try {
      await queueCapture(() => commands.stopMicrophoneCheck(id));
      await onStart(microphone || null);
    } catch (err) {
      setStartError(formatIpcError(err));
      setStarting(false);
      setAttempt((value) => value + 1);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="audio-check-title" aria-describedby="audio-check-description"
      className="m-auto w-[540px] max-w-[calc(100vw-32px)] rounded-window border border-line bg-surface p-6 text-ink shadow-[0_24px_64px_rgba(0,0,0,0.55)] backdrop:bg-black/70"
      onCancel={(event) => {
        event.preventDefault();
        if (!starting) onCancel();
      }}>
      <div className="flex items-center justify-between">
        <h2 id="audio-check-title" className="font-serif text-[22px] font-semibold">{t("check.title")}</h2>
        <button type="button" className="icon-btn" aria-label={t("workspace.close")} onClick={onCancel}
          disabled={starting}><X size={18} aria-hidden="true" /></button>
      </div>
      <p id="audio-check-description" className="mt-1 mb-4 text-muted">{t("check.description")}</p>
      {deviceError && <p className="mb-2 text-xs text-bad" role="alert">{deviceError}</p>}

      <section className="border-t border-line py-3.5">
        <div className="flex items-center justify-between gap-4">
          <h3 className="font-serif text-base font-semibold">{t("check.you")}</h3>
          <select className="field w-60" aria-label={t("check.microphone")} value={microphone} disabled={starting}
            onChange={(event) => setMicrophone(event.target.value)}>
            <option value="">{t("check.defaultDevice")}</option>
            {devices.inputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
          </select>
        </div>
        <div className="mt-2.5 flex items-center gap-3">
          <Meter label={t("check.microphoneLevel")} level={heard ? meterLevel(current?.rms ?? 0) : 0} />
          <span role="status" className={heard ? "text-ok" : "text-muted"}>
            {t(!current ? "check.connecting" : current.error ? "check.unavailable" : heard ? "check.detected" : "check.quiet")}
          </span>
        </div>
        {current?.error && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <p className="flex-1 text-xs text-bad" role="alert">{current.error}</p>
            <button type="button" className="btn" disabled={starting} onClick={() => setAttempt((n) => n + 1)}>
              {t("profile.retry")}
            </button>
          </div>
        )}
      </section>

      <section className="border-t border-line py-3.5">
        <h3 className="font-serif text-base font-semibold">{t("check.interviewer")}</h3>
        <div className="mt-2.5 flex items-center gap-3">
          <Meter label={t("check.systemLevel")} level={meterLevel(system.rms)} />
          <span className={system.heard ? "text-ok" : "text-muted"}>
            {t(system.error ? "check.systemFailed" : system.heard ? "check.detected" : "check.systemQuiet")}
          </span>
        </div>
        {system.error && <p className="mt-1 text-xs text-warn">{system.error}</p>}
      </section>

      <details className="border-y border-line py-3">
        <summary className="cursor-pointer text-[13px] text-accent">{t("check.speakerSection")}</summary>
        <div className="mt-2 flex items-center gap-2">
          <select className="field flex-1" aria-label={t("check.speaker")} value={speaker}
            disabled={starting || tonePlaying}
            onChange={(event) => {
              setSpeaker(event.target.value);
              setSpeakerStatus("idle");
              setSpeakerError("");
            }}>
            <option value="">{t("check.defaultDevice")}</option>
            {devices.outputs.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
          </select>
          <button type="button" className="btn" onClick={() => void playTone()} disabled={starting || tonePlaying}>
            {t(tonePlaying ? "check.playing" : "check.testSpeaker")}
          </button>
        </div>
        <p className="hint mt-1" role="status">{t(speakerStatus === "played" ? "check.played" : "check.outputHint")}</p>
        {speakerError && <p className="text-xs text-bad" role="alert">{speakerError}</p>}
      </details>

      <p className="hint mt-3">{t("check.headphones")}</p>
      <PermissionGuide permissions={permissions} />
      {startError && <p className="mt-2 text-xs text-bad" role="alert">{startError}</p>}

      <footer className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn btn-large" onClick={onCancel} disabled={starting}>
          {t("workspace.cancel")}
        </button>
        <button type="button" className="btn btn-primary btn-large" onClick={() => void start()}
          disabled={!current || Boolean(current.error) || starting || tonePlaying || permissions.blocked}>
          {t(starting ? "check.starting" : "check.start")}
        </button>
      </footer>
    </dialog>
  );
}
